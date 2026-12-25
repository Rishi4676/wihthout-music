import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export interface WithoutUpdaterPlugin {
  checkLatestVersion(): Promise<{
    versionCode: number;
    versionName: string;
    title?: string;
    apkUrl: string;
    forceUpdate?: boolean;
    features?: string[];
    notes?: string;
  }>;
  downloadAndInstall(options: {
    url: string;
  }): Promise<{ status: 'installer_launched' | 'permission_required' }>;
  addListener(
    eventName: 'downloadProgress',
    listenerFunc: (progress: { percent: number; loaded: number; total: number }) => void
  ): Promise<PluginListenerHandle>;
}

export const WithoutUpdater = registerPlugin<WithoutUpdaterPlugin>('WithoutUpdater');
