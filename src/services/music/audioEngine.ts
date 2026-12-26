import { Capacitor } from '@capacitor/core';
import type { PluginListenerHandle } from '@capacitor/core';
import { WithoutAudio } from './nativeAudioPlugin';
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
  private audioCtx: AudioContext | null = null;
  private sourceNode: MediaElementAudioSourceNode | null = null;
  private eqFilters: BiquadFilterNode[] = [];
  private eqEnabled = false;
  private eqBands: number[] = [0, 0, 0, 0, 0];
  private playbackSpeed = 1.0;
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
      // Ignore spurious error events fired when stopping or clearing src
      if (!this.activeSongId || !audio.getAttribute('src')) return;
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
        const mayBeExpired =
          code === 2004 ||
          code === 401 ||
          code === 403 ||
          code === 404 ||
          message.toLowerCase().includes('403') ||
          message.toLowerCase().includes('404') ||
          message.toLowerCase().includes('source');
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
    authToken?: string | null;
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
        authToken: params.authToken ?? null,
        startPositionMs: Math.max(0, Math.round((params.startPositionSec || 0) * 1000)),
        volume: params.volume,
      });
      return;
    }

    if (!this.audio) return;
    this.callbacks.onBufferingChange(true);
    this.audio.volume = params.volume;
    this.audio.playbackRate = this.playbackSpeed;
    this.audio.src = params.streamUrl;
    if (this.eqEnabled && params.streamUrl.startsWith('blob:')) {
      this.ensureWebEqGraph();
      this.applyWebEqBands();
    }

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

  public async updateArtwork(songId: string, artworkUrl: string | null): Promise<void> {
    if (!this.isNativeAndroid || this.audio || !songId || !artworkUrl) return;
    try {
      if (artworkUrl.startsWith('blob:') || artworkUrl.startsWith('data:')) {
        const res = await fetch(artworkUrl);
        if (!res.ok) return;
        const blob = await res.blob();
        const base64 = await new Promise<string | null>((resolve) => {
          const reader = new FileReader();
          reader.onloadend = () =>
            resolve(typeof reader.result === 'string' ? reader.result : null);
          reader.onerror = () => resolve(null);
          reader.readAsDataURL(blob);
        });
        if (!base64) return;
        await WithoutAudio.updateArtwork({ songId, artworkBase64: base64 });
        return;
      }
      if (artworkUrl.startsWith('https://') || artworkUrl.startsWith('http://')) {
        await WithoutAudio.updateArtwork({ songId, artworkUrl });
      }
    } catch {
      // Never interrupt playback if native artwork update fails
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

  public async setPlaybackSpeed(speed: number): Promise<void> {
    const clamped = Math.min(2, Math.max(0.5, Number(speed.toFixed(2))));
    this.playbackSpeed = clamped;
    if (this.isNativeAndroid && !this.audio) {
      await WithoutAudio.setPlaybackSpeed({ speed: clamped }).catch(() => undefined);
      return;
    }
    if (this.audio) {
      this.audio.playbackRate = clamped;
    }
  }

  private ensureWebEqGraph(): boolean {
    if (!this.audio) return false;
    // Only attach Web Audio MediaElementSource when playing a same-origin or blob: URL
    // so cross-origin signed streams without CORS headers are NEVER muted.
    const src = this.audio.src || '';
    const isSafeOrigin =
      src.startsWith('blob:') ||
      src.startsWith('data:') ||
      (src.startsWith('http') && src.startsWith(window.location.origin));
    if (!this.sourceNode && !isSafeOrigin) return false;
    if (this.sourceNode && this.eqFilters.length === 5) return true;

    try {
      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return false;
      const ctx = this.audioCtx || new Ctx();
      this.audioCtx = ctx;
      if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
      const source = this.sourceNode || ctx.createMediaElementSource(this.audio);
      this.sourceNode = source;
      const freqs = [60, 230, 910, 3600, 14000];
      const filters = freqs.map((freq, idx) => {
        const f = ctx.createBiquadFilter();
        f.type = idx === 0 ? 'lowshelf' : idx === freqs.length - 1 ? 'highshelf' : 'peaking';
        f.frequency.value = freq;
        f.Q.value = 1.0;
        f.gain.value = 0;
        return f;
      });
      source.connect(filters[0]);
      for (let i = 0; i < filters.length - 1; i += 1) {
        filters[i].connect(filters[i + 1]);
      }
      filters[filters.length - 1].connect(ctx.destination);
      this.eqFilters = filters;
      return true;
    } catch {
      return false;
    }
  }

  private applyWebEqBands(): void {
    if (this.eqFilters.length !== 5) return;
    const now = this.audioCtx?.currentTime || 0;
    this.eqFilters.forEach((filter, idx) => {
      const gain = this.eqEnabled ? Math.min(12, Math.max(-12, this.eqBands[idx] || 0)) : 0;
      try {
        filter.gain.setTargetAtTime(gain, now, 0.02);
      } catch {
        filter.gain.value = gain;
      }
    });
  }

  public async setEqualizer(enabled: boolean, bands: number[]): Promise<void> {
    this.eqEnabled = enabled;
    this.eqBands = [0, 1, 2, 3, 4].map((i) => Math.min(12, Math.max(-12, Number(bands[i] || 0))));
    if (this.isNativeAndroid && !this.audio) {
      await WithoutAudio.setEqualizer({ enabled: this.eqEnabled, bands: this.eqBands }).catch(
        () => undefined
      );
      return;
    }
    if (this.eqEnabled || this.eqFilters.length === 5) {
      if (this.ensureWebEqGraph()) {
        this.applyWebEqBands();
      }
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
