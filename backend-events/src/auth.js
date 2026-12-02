const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const db = require('./db');
const { createFailureLockout, pruneExpired } = require('./security');

const JWT_SECRET = process.env.JWT_SECRET;
const JWT_ALGORITHM = 'HS256';
// Compared against when the username does not exist, so a wrong username takes as long
// as a wrong password and response timing does not reveal valid admin usernames.
const DUMMY_PASSWORD_HASH = bcrypt.hashSync('valor-africa-timing-equaliser', 12);
// Five wrong passwords lock that admin username for 15 minutes, from any IP.
const adminLockout = createFailureLockout({ maximumFailures: 5, windowMs: 15 * 60 * 1000 });

function initializeAdmin() {
  const username = (process.env.ADMIN_USERNAME || '').trim();
  const password = process.env.ADMIN_PASSWORD || '';
  if (!username || password.length < 16) {
    throw new Error('Set ADMIN_USERNAME and a unique ADMIN_PASSWORD of at least 16 characters before starting the API.');
  }
  const existing = db.prepare('SELECT id FROM admins WHERE username = ?').get(username);
  const passwordHash = bcrypt.hashSync(password, 12);
  if (existing) {
    db.prepare('UPDATE admins SET password_hash = ? WHERE id = ?').run(passwordHash, existing.id);
    return;
  }
  db.prepare('INSERT INTO admins (username, password_hash) VALUES (?, ?)').run(username, passwordHash);
}

function createLoginLimiter(maximumAttempts = 8) {
  const attempts = new Map();
  const windowMs = 10 * 60 * 1000;
  let lastPrune = Date.now();
  return function loginLimiter(req, res, next) {
    const now = Date.now();
    if (now - lastPrune > 60 * 1000) {
      pruneExpired(attempts, windowMs, now);
      lastPrune = now;
    }
    const key = req.ip;
    let entry = attempts.get(key);
    if (!entry || now - entry.startedAt > windowMs) {
      entry = { startedAt: now, count: 0 };
      attempts.set(key, entry);
    }
    entry.count += 1;
    if (entry.count > maximumAttempts) {
      return res.status(429).json({ error: 'Too many login attempts. Try again in 10 minutes.' });
    }
    next();
  };
}

function requireAdmin(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) return res.status(401).json({ error: 'Admin sign-in is required.' });
  let payload;
  try {
    payload = jwt.verify(token, JWT_SECRET, { algorithms: [JWT_ALGORITHM] });
  } catch (error) {
    return res.status(401).json({ error: 'Your admin session has expired. Sign in again.' });
  }
  if (payload.role !== 'admin') return res.status(403).json({ error: 'Admin access is required.' });
  // A token stops working as soon as its admin is removed or renamed.
  const admin = db.prepare('SELECT id FROM admins WHERE id = ? AND username = ?').get(payload.sub, payload.username);
  if (!admin) return res.status(401).json({ error: 'Your admin session has expired. Sign in again.' });
  req.admin = payload;
  next();
}

function adminLockoutKey(username) {
  return `admin:${String(username).trim().toLowerCase()}`;
}

function isAdminLocked(username) {
  return adminLockout.isLocked(adminLockoutKey(username));
}

function login(username, password) {
  const key = adminLockoutKey(username);
  if (adminLockout.isLocked(key)) return null;
  const admin = db.prepare('SELECT id, username, password_hash FROM admins WHERE username = ?').get(username);
  const passwordMatches = bcrypt.compareSync(password, admin ? admin.password_hash : DUMMY_PASSWORD_HASH);
  if (!admin || !passwordMatches) {
    adminLockout.fail(key);
    return null;
  }
  adminLockout.reset(key);
  return jwt.sign(
    { sub: admin.id, username: admin.username, role: 'admin' },
    JWT_SECRET,
    { expiresIn: '8h', algorithm: JWT_ALGORITHM }
  );
}

module.exports = { createLoginLimiter, initializeAdmin, isAdminLocked, login, requireAdmin };
