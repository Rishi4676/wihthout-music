import { type Env, HttpError } from '../types';

export function resolveCorsHeaders(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get('Origin') || '';
  const allowedList = (env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const isAllowed = origin && allowedList.includes(origin);
  const headers: Record<string, string> = {
    Vary: 'Origin',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '86400',
  };

  if (isAllowed) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  return headers;
}

export function jsonResponse(
  data: unknown,
  status: number,
  corsHeaders: Record<string, string>
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...corsHeaders,
    },
  });
}

// Per-isolate sliding-window rate limiter (best-effort; pair with Cloudflare WAF/Rate Limiting in production).
const buckets = new Map<string, number[]>();

export function enforceRateLimit(
  key: string,
  maxRequests: number,
  windowMs: number
): void {
  const now = Date.now();
  const windowStart = now - windowMs;
  const existing = buckets.get(key) || [];
  const pruned = existing.filter((t) => t > windowStart);

  if (pruned.length >= maxRequests) {
    throw new HttpError(429, 'Rate limit exceeded. Please slow down and try again shortly.', 'RATE_LIMITED');
  }

  pruned.push(now);
  buckets.set(key, pruned);

  // Prevent unbounded Map growth
  if (buckets.size > 5000) {
    for (const [k, times] of buckets.entries()) {
      if (times.length === 0 || times[times.length - 1] < windowStart) {
        buckets.delete(k);
      }
    }
  }
}
