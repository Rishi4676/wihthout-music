import { registerPlugin } from '@capacitor/core';

export interface WithoutDrivePlugin {
  /**
   * Retrieves a fresh Google Drive OAuth access token silently for the previously
   * authorized Google account using Google Play Services — zero login popup or UI.
   */
  getSilentAccessToken(options: {
    scope: string;
    email?: string | null;
    clearToken?: boolean;
  }): Promise<{
    accessToken: string | null;
    email: string | null;
    needsConsent?: boolean;
  }>;

  /**
   * Clears the cached GoogleSignIn account (and optionally revokes stale grants
   * when upgrading Drive OAuth scopes so Google displays the fresh consent screen).
   */
  disconnect(options?: { revoke?: boolean }): Promise<void>;
}

export const WithoutDrive = registerPlugin<WithoutDrivePlugin>('WithoutDrive');
