const MAX_TRACKED_KEYS = 2048;

export function createAuthFailureLimiter({
  windowMs = 60_000,
  maxFailures = Number(process.env.AUTH_FAILURE_LIMIT_PER_MINUTE) || 120,
  now = Date.now,
} = {}) {
  const buckets = new Map();

  function prune(current) {
    for (const [key, entry] of buckets) {
      if (entry.until <= current) buckets.delete(key);
    }
    while (buckets.size >= MAX_TRACKED_KEYS) {
      buckets.delete(buckets.keys().next().value);
    }
  }

  return function authFailureLimiter(req, res, next) {
    const current = now();
    const ip = req.socket?.remoteAddress || 'unknown';
    const existing = buckets.get(ip);
    if (existing && existing.until > current && existing.count >= maxFailures) {
      res.set('Retry-After', String(Math.max(1, Math.ceil((existing.until - current) / 1000))));
      return res.status(429).json({ error: 'Too many failed authentication attempts. Please wait and try again.' });
    }

    res.on('finish', () => {
      const status = res.statusCode;
      const url = req.originalUrl || req.url || '';
      const isAuthFailure =
        status === 401 ||
        (status === 410 && url.startsWith('/pod/')) ||
        (status === 404 && (url.startsWith('/api/pod/') || url.startsWith('/api/driver-login/')));
      if (!isAuthFailure) return;

      const t = now();
      const entry = buckets.get(ip);
      if (entry && entry.until > t) {
        entry.count += 1;
      } else {
        if (buckets.size >= MAX_TRACKED_KEYS) prune(t);
        buckets.set(ip, { count: 1, until: t + windowMs });
      }
    });

    next();
  };
}
