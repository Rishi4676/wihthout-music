import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export interface NativeTrackMetadata {
  songId: string;
  title: string;
  artist: string;
  album: string;
  artworkUrl?: string | null;
  streamUrl: string;
  authToken?: string | null;
  startPositionMs?: number;
  volume?: number;
}

export interface WithoutAudioPlugin {
  playTrack(options: NativeTrackMetadata): Promise<void>;
  updateStreamUrl(options: { songId: string; streamUrl: string; authToken?: string | null; positionMs?: number; autoPlay?: boolean }): Promise<void>;
  updateArtwork(options: { songId: string; artworkUrl?: string | null; artworkBase64?: string | null }): Promise<void>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  stop(): Promise<void>;
  seekTo(options: { positionMs: number }): Promise<void>;
  setVolume(options: { volume: number }): Promise<void>;
  setPlaybackSpeed(options: { speed: number }): Promise<void>;
  setEqualizer(options: { enabled: boolean; bands: number[] }): Promise<void>;
  getPosition(): Promise<{ positionMs: number; durationMs: number; isPlaying: boolean }>;
  addListener(
    eventName: 'playbackState',
    listenerFunc: (state: {
      isPlaying: boolean;
      isBuffering: boolean;
      positionMs: number;
      durationMs: number;
      songId?: string;
    }) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'trackEnded',
    listenerFunc: (event: { songId?: string }) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'remoteAction',
    listenerFunc: (event: { action: 'next' | 'previous' | 'play' | 'pause' }) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'playbackError',
    listenerFunc: (event: { message: string; code?: number; songId?: string }) => void
  ): Promise<PluginListenerHandle>;
}

export const WithoutAudio = registerPlugin<WithoutAudioPlugin>('WithoutAudio');
