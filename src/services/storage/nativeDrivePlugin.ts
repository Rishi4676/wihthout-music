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
   * Clears the cached GoogleSignIn account ONLY when the user explicitly clicks Disconnect.
   */
  disconnect(): Promise<void>;
}

export const WithoutDrive = registerPlugin<WithoutDrivePlugin>('WithoutDrive');
