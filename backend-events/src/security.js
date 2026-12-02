// Shared hardening helpers: response security headers, a general per-IP request limit,
// per-identity sign-in lockouts, and a weak-password check.

// Counters live in memory, so every map is pruned regularly to keep a flood of distinct
// IPs or emails from growing it without bound.
function pruneExpired(map, windowMs, now = Date.now()) {
  for (const [key, entry] of map) {
    if (now - entry.startedAt > windowMs) map.delete(key);
  }
}

function createWindowCounter(windowMs) {
  const entries = new Map();
  let lastPrune = Date.now();
  return {
    hit(key) {
      const now = Date.now();
      if (now - lastPrune > 60 * 1000) {
        pruneExpired(entries, windowMs, now);
        lastPrune = now;
      }
      let entry = entries.get(key);
      if (!entry || now - entry.startedAt > windowMs) {
        entry = { startedAt: now, count: 0 };
        entries.set(key, entry);
      }
      entry.count += 1;
      return entry;
    },
    peek(key) {
      const entry = entries.get(key);
      if (!entry || Date.now() - entry.startedAt > windowMs) return null;
      return entry;
    },
    reset(key) {
      entries.delete(key);
    },
    get size() {
      return entries.size;
    }
  };
}

// Locks one identity (an email or admin username) after repeated wrong passwords,
// whichever IP the attempts come from, which stops distributed password guessing.
function createFailureLockout({ maximumFailures = 10, windowMs = 15 * 60 * 1000 } = {}) {
  const counter = createWindowCounter(windowMs);
  return {
    isLocked(key) {
      const entry = counter.peek(key);
      return Boolean(entry && entry.count >= maximumFailures);
    },
    fail(key) {
      counter.hit(key);
    },
    reset(key) {
      counter.reset(key);
    }
  };
}

// A coarse ceiling on every API request from one IP. Route-specific limiters stay in place
// for sign-in, codes and submissions; this one stops scraping and request floods.
function createApiRateLimiter({ maximum = 3000, windowMs = 5 * 60 * 1000 } = {}) {
  const counter = createWindowCounter(windowMs);
  return function apiRateLimiter(req, res, next) {
    const entry = counter.hit(req.ip || 'unknown');
    if (entry.count > maximum) {
      const retryAfter = Math.max(1, Math.ceil((entry.startedAt + windowMs - Date.now()) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      return res.status(429).json({ error: 'Too many requests. Please slow down and try again shortly.' });
    }
    next();
  };
}

const ADMIN_PAGE_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' https: data: blob:",
  "media-src 'self' https: blob:",
  "connect-src 'self'",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'"
].join('; ');

function securityHeaders(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  if (req.secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  if (req.path === '/admin' || req.path.startsWith('/admin-assets')) {
    res.setHeader('Content-Security-Policy', ADMIN_PAGE_CSP);
  } else if (req.path.startsWith('/api/')) {
    // JSON responses never need to run anything or be framed.
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    // Signed-in responses carry personal data: keep them out of shared and browser caches.
    if (req.headers.authorization || req.headers['x-order-access']) res.setHeader('Cache-Control', 'no-store');
  }
  next();
}

const COMMON_PASSWORDS = new Set([
  '12345678', '123456789', '1234567890', '0123456789', '87654321', '11111111', '00000000',
  '12341234', '11223344', '12121212', 'password', 'password1', 'password12', 'password123',
  'passw0rd', 'p@ssw0rd', 'p@ssword', 'qwertyui', 'qwerty123', 'qwertyuiop', 'asdfghjk',
  'asdfghjkl', 'iloveyou', 'iloveyou1', 'abc12345', 'abcd1234', 'abcdefgh', 'letmein1',
  'welcome1', 'welcome123', 'sunshine', 'football', 'baseball', 'princess', 'superman',
  'trustno1', 'whatever', 'admin123', 'administrator', 'changeme', 'monkey123', 'dragon123',
  'kenya123', 'kenya2024', 'kenya2025', 'kenya2026', 'nairobi1', 'nairobi123', 'valorafrica',
  'valor123', 'valorafrica1', 'valorafrica123', 'mpesa123', 'jesus123', 'blessed1'
]);

// Returns a message when the password is too easy to guess, otherwise null.
function weakPasswordReason(password, email = '') {
  const lowered = String(password).toLowerCase();
  if (COMMON_PASSWORDS.has(lowered)) return 'That password is too common. Choose something harder to guess.';
  if (/^(.)\1+$/.test(lowered)) return 'Choose a password that is not one repeated character.';
  const localPart = String(email).toLowerCase().split('@')[0];
  if (localPart.length >= 4 && (lowered === localPart || lowered === String(email).toLowerCase())) {
    return 'Your password must not be your email address.';
  }
  return null;
}

module.exports = {
  createApiRateLimiter,
  createFailureLockout,
  createWindowCounter,
  pruneExpired,
  securityHeaders,
  weakPasswordReason,
  ADMIN_PAGE_CSP
};
