import { createRemoteJWKSet, jwtVerify } from 'jose';
import { type AuthenticatedUser, type Env, HttpError } from '../types';

const FIREBASE_JWKS_URL = new URL(
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'
);

// Cached across invocations inside the same Worker isolate
const jwks = createRemoteJWKSet(FIREBASE_JWKS_URL, {
  cooldownDuration: 30_000,
  cacheMaxAge: 3_600_000,
});

export async function verifyFirebaseToken(
  request: Request,
  env: Env,
  options: { requireVerifiedEmail?: boolean } = {}
): Promise<AuthenticatedUser> {
  const projectId = env.FIREBASE_PROJECT_ID;
  if (!projectId || projectId === 'your-firebase-project-id') {
    throw new HttpError(503, 'Worker FIREBASE_PROJECT_ID is not configured.', 'CONFIG_MISSING');
  }

  const authHeader = request.headers.get('Authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    throw new HttpError(401, 'Missing Authorization Bearer token.', 'AUTH_MISSING');
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    throw new HttpError(401, 'Empty Authorization token.', 'AUTH_MISSING');
  }

  try {
    const { payload } = await jwtVerify(token, jwks, {
      algorithms: ['RS256'],
      issuer: `https://securetoken.google.com/${projectId}`,
      audience: projectId,
      clockTolerance: 5,
    });

    if (typeof payload.sub !== 'string' || payload.sub.length === 0 || payload.sub.length > 128) {
      throw new HttpError(401, 'Invalid token subject claim.', 'AUTH_INVALID_SUB');
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (typeof payload.auth_time === 'number' && payload.auth_time > nowSec + 10) {
      throw new HttpError(401, 'Invalid token auth_time claim.', 'AUTH_INVALID_TIME');
    }

    const emailVerified = payload.email_verified === true;
    const enforceVerified =
      options.requireVerifiedEmail ?? env.REQUIRE_EMAIL_VERIFICATION !== 'false';

    if (enforceVerified && !emailVerified) {
      throw new HttpError(
        403,
        'Please verify your email address before accessing your cloud library.',
        'EMAIL_NOT_VERIFIED'
      );
    }

    return {
      uid: payload.sub,
      email: typeof payload.email === 'string' ? payload.email : null,
      emailVerified,
      name: typeof payload.name === 'string' ? payload.name : null,
    };
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(401, 'Invalid or expired Firebase ID token.', 'AUTH_INVALID');
  }
}
