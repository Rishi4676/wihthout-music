import { Capacitor } from '@capacitor/core';
import type { PluginListenerHandle } from '@capacitor/core';
import { WithoutAudio } from './nativeAudioPlugin';
import { detectArtworkMimeType } from '@/utils/extractArtwork';
import type { Song } from '@/types';

export interface EngineCallbacks {
  onPlayStateChange: (playing: boolean) => void;
  onBufferingChange: (buffering: boolean) => void;
  onTimeUpdate: (currentTimeSec: number, durationSec: number) => void;
  onEnded: () => void;
  onError: (message: string, mayBeExpiredUrl: boolean) => void;
  onNext: () => void;
  onPrevious: () => void;
}

/**
 * Shared cloud streaming engine:
 * - Web: HTML5 Audio with HTTP Range / 206 Partial Content direct from private R2 signed URLs
 *        plus Media Session API for lock-screen / hardware media keys.
 * - Android (Capacitor): Custom native AndroidX Media3 (ExoPlayer + MediaSessionService) plugin
 *        supporting background playback, notification controls, headphone buttons, and audio focus.
 *
 * Neither backend saves full audio files to localStorage, IndexedDB, or permanent disk cache.
 */
export class CloudAudioEngine {
  private readonly isNativeAndroid: boolean;
  private audio: HTMLAudioElement | null = null;
  private preloadedUrl: string | null = null;
  private callbacks: EngineCallbacks;
  private nativeListeners: PluginListenerHandle[] = [];
  private activeSongId: string | null = null;

  constructor(callbacks: EngineCallbacks) {
    this.callbacks = callbacks;
    this.isNativeAndroid = Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';

    if (this.isNativeAndroid) {
      void this.attachNativeListeners();
    } else {
      this.initWebAudio();
    }
  }

  public get platform(): 'android-media3' | 'web-html5' {
    return this.isNativeAndroid ? 'android-media3' : 'web-html5';
  }

  private initWebAudio() {
    const audio = new Audio();
    // Use 'auto' for the active stream so the browser immediately buffers the first chunks
    // for fast startup and smooth seeking (still temporary RAM buffer only, never offline save).
    audio.preload = 'auto';
    // Do NOT set crossOrigin unless needed for Web Audio API analysis;
    // standard HTML5 Audio range streaming works seamlessly with presigned R2 URLs.

    audio.addEventListener('play', () => this.callbacks.onPlayStateChange(true));
    audio.addEventListener('playing', () => {
      this.callbacks.onBufferingChange(false);
      this.callbacks.onPlayStateChange(true);
    });
    audio.addEventListener('pause', () => this.callbacks.onPlayStateChange(false));
    audio.addEventListener('waiting', () => this.callbacks.onBufferingChange(true));
    audio.addEventListener('seeking', () => this.callbacks.onBufferingChange(true));
    audio.addEventListener('seeked', () => this.callbacks.onBufferingChange(false));
    audio.addEventListener('canplay', () => this.callbacks.onBufferingChange(false));
    audio.addEventListener('timeupdate', () => {
      const dur = Number.isFinite(audio.duration) ? audio.duration : 0;
      this.callbacks.onTimeUpdate(audio.currentTime || 0, dur);
    });
    audio.addEventListener('loadedmetadata', () => {
      const dur = Number.isFinite(audio.duration) ? audio.duration : 0;
      this.callbacks.onTimeUpdate(audio.currentTime || 0, dur);
    });
    audio.addEventListener('ended', () => this.callbacks.onEnded());
    audio.addEventListener('error', () => {
      this.callbacks.onBufferingChange(false);
      const code = audio.error?.code;
      // MEDIA_ERR_NETWORK (2) or MEDIA_ERR_SRC_NOT_SUPPORTED (4) frequently happen when a signed URL expires (403)
      const mayBeExpired = code === MediaError.MEDIA_ERR_NETWORK || code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED;
      const msg =
        code === MediaError.MEDIA_ERR_NETWORK
          ? 'Network interruption while streaming audio.'
          : code === MediaError.MEDIA_ERR_DECODE
            ? 'Unable to decode this audio file in your browser.'
            : code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED
              ? 'Stream source unavailable or playback URL expired.'
              : 'Playback error occurred.';
      this.callbacks.onError(msg, mayBeExpired);
    });

    this.audio = audio;

    if ('mediaSession' in navigator) {
      try {
        navigator.mediaSession.setActionHandler('play', () => {
          void this.resume();
        });
        navigator.mediaSession.setActionHandler('pause', () => {
          void this.pause();
        });
        navigator.mediaSession.setActionHandler('previoustrack', () => this.callbacks.onPrevious());
        navigator.mediaSession.setActionHandler('nexttrack', () => this.callbacks.onNext());
        navigator.mediaSession.setActionHandler('seekto', (details) => {
          if (typeof details.seekTime === 'number') {
            void this.seek(details.seekTime);
          }
        });
      } catch {
        // Ignore unsupported handlers on older browsers
      }
    }
  }

  private async attachNativeListeners() {
    try {
      const h1 = await WithoutAudio.addListener('playbackState', (state) => {
        this.callbacks.onPlayStateChange(state.isPlaying);
        this.callbacks.onBufferingChange(state.isBuffering);
        this.callbacks.onTimeUpdate(state.positionMs / 1000, state.durationMs / 1000);
      });
      const h2 = await WithoutAudio.addListener('trackEnded', () => this.callbacks.onEnded());
      const h3 = await WithoutAudio.addListener('remoteAction', ({ action }) => {
        if (action === 'next') this.callbacks.onNext();
        else if (action === 'previous') this.callbacks.onPrevious();
        else if (action === 'play') this.callbacks.onPlayStateChange(true);
        else if (action === 'pause') this.callbacks.onPlayStateChange(false);
      });
      const h4 = await WithoutAudio.addListener('playbackError', ({ message, code }) => {
        const mayBeExpired = code === 2004 || code === 403 || message.toLowerCase().includes('403') || message.toLowerCase().includes('source');
        this.callbacks.onError(message || 'Native playback error.', mayBeExpired);
      });
      this.nativeListeners.push(h1, h2, h3, h4);
    } catch (err) {
      console.warn('WithoutAudio native plugin unavailable, falling back to web audio:', err);
      this.initWebAudio();
    }
  }

  /**
   * Silently warms up the next track's TLS connection & first 2 bytes via fetch Range request
   * (does NOT create a competing Audio element, keeping mobile Chrome/Safari playback rock-solid).
   */
  public preloadNext(streamUrl: string): void {
    if (this.isNativeAndroid) return;
    if (!streamUrl || this.preloadedUrl === streamUrl) return;
    this.preloadedUrl = streamUrl;
    void fetch(streamUrl, { method: 'GET', headers: { Range: 'bytes=0-1' } }).catch(() => undefined);
  }

  public async loadAndPlay(params: {
    song: Song;
    streamUrl: string;
    artworkUrl?: string | null;
    startPositionSec?: number;
    volume: number;
    autoPlay?: boolean;
  }): Promise<void> {
    this.activeSongId = params.song.songId;

    if (this.isNativeAndroid && !this.audio) {
      await WithoutAudio.playTrack({
        songId: params.song.songId,
        title: params.song.title,
        artist: params.song.artist,
        album: params.song.album,
        artworkUrl: params.artworkUrl ?? null,
        streamUrl: params.streamUrl,
        startPositionMs: Math.max(0, Math.round((params.startPositionSec || 0) * 1000)),
        volume: params.volume,
      });
      return;
    }

    if (!this.audio) return;
    this.callbacks.onBufferingChange(true);
    this.audio.volume = params.volume;
    this.audio.src = params.streamUrl;

    const startAt = Math.max(0, params.startPositionSec || 0);
    if (startAt > 0) {
      const applyStart = () => {
        if (this.audio && Number.isFinite(startAt)) {
          try {
            this.audio.currentTime = startAt;
          } catch {
            // Browser may reject seek before metadata is loaded
          }
        }
      };
      this.audio.addEventListener('loadedmetadata', applyStart, { once: true });
    }

    if ('mediaSession' in navigator) {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: params.song.title,
        artist: params.song.artist,
        album: params.song.album,
        artwork: params.artworkUrl
          ? [
              {
                src: params.artworkUrl,
                sizes: '512x512',
                type: detectArtworkMimeType(params.artworkUrl),
              },
            ]
          : [],
      });
    }

    if (params.autoPlay !== false) {
      try {
        await this.audio.play();
      } catch (err) {
        // Switching tracks quickly aborts the previous play() promise — safe to ignore
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
        this.callbacks.onBufferingChange(false);
        this.callbacks.onPlayStateChange(false);
        if (err instanceof DOMException && err.name === 'NotAllowedError') {
          this.callbacks.onError('Tap Play to start audio playback (browser autoplay policy).', false);
        } else {
          throw err;
        }
      }
    }
  }

  public async replaceStreamUrl(streamUrl: string, resumeAtSec: number, autoPlay: boolean): Promise<void> {
    if (this.isNativeAndroid && !this.audio && this.activeSongId) {
      await WithoutAudio.updateStreamUrl({
        songId: this.activeSongId,
        streamUrl,
        positionMs: Math.max(0, Math.round(resumeAtSec * 1000)),
        autoPlay,
      });
      return;
    }

    if (!this.audio) return;
    this.audio.src = streamUrl;
    const restore = () => {
      if (!this.audio) return;
      try {
        this.audio.currentTime = Math.max(0, resumeAtSec);
      } catch {
        // Ignore
      }
    };
    this.audio.addEventListener('loadedmetadata', restore, { once: true });
    if (autoPlay) {
      await this.audio.play().catch(() => undefined);
    }
  }

  public async resume(): Promise<void> {
    if (this.isNativeAndroid && !this.audio) {
      await WithoutAudio.resume();
      return;
    }
    if (this.audio && this.audio.src) {
      await this.audio.play();
    }
  }

  public async pause(): Promise<void> {
    if (this.isNativeAndroid && !this.audio) {
      await WithoutAudio.pause();
      return;
    }
    this.audio?.pause();
  }

  public async stop(): Promise<void> {
    this.activeSongId = null;
    if ('mediaSession' in navigator) {
      try {
        navigator.mediaSession.playbackState = 'none';
        navigator.mediaSession.metadata = null;
      } catch {
        // Ignore browser quirks
      }
    }
    if (this.isNativeAndroid && !this.audio) {
      await WithoutAudio.stop();
      return;
    }
    if (this.audio) {
      this.audio.pause();
      this.audio.removeAttribute('src');
      this.audio.load();
    }
  }

  public async seek(positionSec: number): Promise<void> {
    const safe = Math.max(0, positionSec);
    if (this.isNativeAndroid && !this.audio) {
      await WithoutAudio.seekTo({ positionMs: Math.round(safe * 1000) });
      return;
    }
    if (this.audio && this.audio.src) {
      this.audio.currentTime = safe;
    }
  }

  public async setVolume(volume: number): Promise<void> {
    const clamped = Math.min(1, Math.max(0, volume));
    if (this.isNativeAndroid && !this.audio) {
      await WithoutAudio.setVolume({ volume: clamped });
      return;
    }
    if (this.audio) {
      this.audio.volume = clamped;
    }
  }

  public destroy(): void {
    void this.stop();
    this.nativeListeners.forEach((h) => void h.remove());
    this.nativeListeners = [];
    this.preloadedUrl = null;
    this.audio = null;
  }
}
