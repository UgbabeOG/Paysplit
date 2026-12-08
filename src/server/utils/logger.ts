const REDACTED_KEYS = new Set([
  'password',
  'passwordHash',
  'password_hash',
  'nin',
  'bvn',
  'ninEncrypted',
  'bvnEncrypted',
  'token',
  'authorization',
  'secret',
  'apiKey',
  'selfieBase64',
  'selfie_image',
]);

function sanitize(value: unknown, depth = 0): unknown {
  if (depth > 4) return '[Truncated]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    if (value.startsWith('Bearer ')) return 'Bearer [REDACTED]';
    if (value.startsWith('sk_')) return 'sk_[REDACTED]';
    return value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => sanitize(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (REDACTED_KEYS.has(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitize(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

export const logger = {
  info(message: string, meta?: Record<string, unknown>) {
    console.log(
      JSON.stringify({
        level: 'info',
        ts: new Date().toISOString(),
        message,
        ...(meta ? (sanitize(meta) as Record<string, unknown>) : {}),
      }),
    );
  },
  warn(message: string, meta?: Record<string, unknown>) {
    console.warn(
      JSON.stringify({
        level: 'warn',
        ts: new Date().toISOString(),
        message,
        ...(meta ? (sanitize(meta) as Record<string, unknown>) : {}),
      }),
    );
  },
  error(message: string, meta?: Record<string, unknown>) {
    console.error(
      JSON.stringify({
        level: 'error',
        ts: new Date().toISOString(),
        message,
        ...(meta ? (sanitize(meta) as Record<string, unknown>) : {}),
      }),
    );
  },
};
