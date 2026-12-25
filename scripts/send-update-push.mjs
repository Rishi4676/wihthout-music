import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Zero-dependency instant Firebase Cloud Messaging (FCM HTTP v1) broadcaster.
 * Sends a high-priority push notification to topic "all-users" so every Android
 * device wakes up and alerts the user the exact second a new update is released.
 */
function base64Url(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=+$/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function loadServiceAccount() {
  const envJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (envJson && envJson.trim()) {
    return JSON.parse(envJson);
  }
  const keyArgIdx = process.argv.indexOf('--key');
  if (keyArgIdx !== -1 && process.argv[keyArgIdx + 1]) {
    const filePath = path.resolve(process.argv[keyArgIdx + 1]);
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  }
  throw new Error('Missing FIREBASE_SERVICE_ACCOUNT_JSON env var (or --key <path>).');
}

async function fetchGoogleAccessToken(sa) {
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = base64Url(
    JSON.stringify({
      iss: sa.client_email,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600,
    })
  );
  const signingInput = `${header}.${claim}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(signingInput);
  const signature = signer
    .sign(sa.private_key, 'base64')
    .replace(/=+$/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  const assertion = `${signingInput}.${signature}`;

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  });
  if (!res.ok) {
    throw new Error(`OAuth2 token exchange failed (HTTP ${res.status}): ${await res.text()}`);
  }
  const data = await res.json();
  return data.access_token;
}

async function main() {
  const versionPath = path.resolve(process.cwd(), 'public/version.json');
  const version = JSON.parse(fs.readFileSync(versionPath, 'utf8'));

  const title = `New Update · v${version.versionName}`;
  const highlight = version.features?.[0] || version.notes || 'Tap to update inside WITHOUT.';
  const body = `${version.title || 'Update and enjoy the music!'} — ${highlight}`;

  if (process.argv.includes('--dry-run')) {
    console.log('DRY RUN FCM payload:', JSON.stringify({ topic: 'all-users', title, body, versionCode: version.versionCode }, null, 2));
    return;
  }

  const sa = loadServiceAccount();
  if (!sa.project_id || !sa.client_email || !sa.private_key) {
    throw new Error('Invalid Firebase service account JSON.');
  }

  const accessToken = await fetchGoogleAccessToken(sa);
  const endpoint = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(sa.project_id)}/messages:send`;

  const payload = {
    message: {
      topic: 'all-users',
      notification: {
        title,
        body,
      },
      data: {
        type: 'app_update',
        versionCode: String(version.versionCode),
        versionName: String(version.versionName),
        apkUrl: String(version.apkUrl || ''),
        title,
        body,
      },
      android: {
        priority: 'HIGH',
        notification: {
          channel_id: 'without-updates',
          icon: 'ic_stat_without',
          color: '#8B5CF6',
          default_sound: true,
          default_vibrate_timings: true,
          tag: `without-update-${version.versionCode}`,
        },
      },
    },
  };

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });

  const text = await res.text();
  if (!res.ok) {
    throw new Error(`FCM send failed (HTTP ${res.status}): ${text}`);
  }
  console.log('Instant FCM push sent to all-users:', text);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
