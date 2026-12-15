// In-memory rate limits for login and signup.
//
// The API runs as a single instance (a Render service with a disk can't
// scale out), so counting in memory is enough. Counts reset when the server
// restarts, which is fine for limits measured in minutes.

const MAX_BUCKETS = 100000;
const buckets = new Map(); // `${name}:${key}` -> { count, resetAt }
let lastSweep = 0;

function sweep(now) {
  if (now - lastSweep < 60 * 1000 && buckets.size < MAX_BUCKETS) return;
  lastSweep = now;
  for (const [id, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(id);
  }
  // Still too many live entries (someone spraying keys): drop the oldest.
  if (buckets.size >= MAX_BUCKETS) {
    let excess = buckets.size - Math.floor(MAX_BUCKETS * 0.9);
    for (const id of buckets.keys()) {
      if (excess-- <= 0) break;
      buckets.delete(id);
    }
  }
}

// IPv6 users typically control a whole /64, so count those together.
function ipv6Prefix(ip) {
  const address = ip.split('%')[0].toLowerCase();
  let groups;
  if (address.includes('::')) {
    const [head, tail] = address.split('::');
    const h = head ? head.split(':') : [];
    const t = tail ? tail.split(':') : [];
    groups = [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t];
  } else {
    groups = address.split(':');
  }
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

function normalizeIp(value) {
  let ip = String(value || '').trim().slice(0, 64);
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  if (!ip) return 'unknown';
  return /^[0-9a-f:%.]+$/i.test(ip) && ip.includes(':') ? ipv6Prefix(ip) : ip;
}

function headerValue(req, name) {
  const value = req.headers[name];
  const first = Array.isArray(value) ? value[0] : value;
  return typeof first === 'string' ? first.split(',')[0].trim() : '';
}

// Who is calling. On Render, Cloudflare puts the address that connected to
// it in cf-connecting-ip and refuses requests that try to set that header
// themselves. For requests the Vercel frontend proxies (its /api rewrite),
// that address is one of Vercel's servers, and Vercel puts the visitor's
// address in x-vercel-forwarded-for, overwriting any value the visitor sent.
// (X-Forwarded-For can't be used: Vercel passes a visitor's own value on.)
//
// Someone calling the API directly, skipping Vercel, could fake
// x-vercel-forwarded-for, so every limit keyed on the visitor is paired with
// a looser one keyed on the connecting address, which can't be faked.
// Locally there are no proxies and both fall back to the socket address.
function connectionKey(req) {
  return normalizeIp(headerValue(req, 'cf-connecting-ip') || req.ip || (req.socket && req.socket.remoteAddress));
}

function visitorKey(req) {
  return normalizeIp(
    headerValue(req, 'x-vercel-forwarded-for') ||
      headerValue(req, 'cf-connecting-ip') ||
      req.ip ||
      (req.socket && req.socket.remoteAddress)
  );
}

function minutesLeft(ms) {
  const minutes = Math.max(1, Math.ceil(ms / 60000));
  return `${minutes} minute${minutes === 1 ? '' : 's'}`;
}

/**
 * Create a limiter middleware.
 *  name      label for this limit
 *  windowMs  length of the counting window
 *  max       requests allowed per key per window
 *  keyFor    req -> key string, or null to skip limiting this request
 *  counts    res -> whether a finished request should count (default: all)
 *  message   wait text -> error message shown to the user
 */
function createLimiter({ name, windowMs, max, keyFor, counts = () => true, message }) {
  return (req, res, next) => {
    const key = keyFor(req);
    if (!key) return next();

    const now = Date.now();
    sweep(now);

    const id = `${name}:${key}`;
    let bucket = buckets.get(id);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + windowMs };
      buckets.set(id, bucket);
    }

    if (bucket.count >= max) {
      const waitMs = bucket.resetAt - now;
      res.set('Retry-After', String(Math.ceil(waitMs / 1000)));
      return res.status(429).json({ error: message(minutesLeft(waitMs)) });
    }

    // Count the attempt up front so parallel requests can't slip past the
    // limit, then give it back if it turns out not to count.
    bucket.count += 1;
    res.on('finish', () => {
      if (!counts(res)) bucket.count = Math.max(0, bucket.count - 1);
    });
    next();
  };
}

const FIFTEEN_MINUTES = 15 * 60 * 1000;
const ONE_HOUR = 60 * 60 * 1000;
const failedLogin = (res) => res.statusCode === 401;

function loginIdentifier(req) {
  const login = req.body && typeof req.body.username === 'string' ? req.body.username : '';
  const normalized = login.trim().toLowerCase().slice(0, 254);
  return normalized || null;
}

const loginLimiters = [
  // Password guessing from one network, across any accounts.
  createLimiter({
    name: 'login-visitor',
    windowMs: FIFTEEN_MINUTES,
    max: 20,
    keyFor: visitorKey,
    counts: failedLogin,
    message: (wait) => `Too many failed login attempts. Please wait ${wait} and try again.`,
  }),
  // Cap for direct callers faking the visitor header (see visitorKey).
  createLimiter({
    name: 'login-connection',
    windowMs: FIFTEEN_MINUTES,
    max: 100,
    keyFor: connectionKey,
    counts: failedLogin,
    message: (wait) => `Too many failed login attempts. Please wait ${wait} and try again.`,
  }),
  // Password guessing against one account, from anywhere.
  createLimiter({
    name: 'login-account',
    windowMs: FIFTEEN_MINUTES,
    max: 10,
    keyFor: loginIdentifier,
    counts: failedLogin,
    message: (wait) =>
      `Too many failed login attempts for this account. Please wait ${wait} and try again.`,
  }),
];

const registerLimiters = [
  // Backstop against mass account creation, however it is spread out.
  createLimiter({
    name: 'signup-all',
    windowMs: ONE_HOUR,
    max: 200,
    keyFor: () => 'all',
    counts: (res) => res.statusCode === 201,
    message: (wait) =>
      `Too many new accounts are being created right now. Please try again in ${wait}.`,
  }),
  // Signup attempts from one network.
  createLimiter({
    name: 'register-visitor',
    windowMs: ONE_HOUR,
    max: 10,
    keyFor: visitorKey,
    message: (wait) => `Too many signup attempts from your network. Please try again in ${wait}.`,
  }),
  // Cap for direct callers faking the visitor header (see visitorKey).
  createLimiter({
    name: 'register-connection',
    windowMs: ONE_HOUR,
    max: 50,
    keyFor: connectionKey,
    message: (wait) => `Too many signup attempts from your network. Please try again in ${wait}.`,
  }),
];

module.exports = {
  createLimiter,
  visitorKey,
  connectionKey,
  loginLimiters,
  registerLimiters,
  _reset: () => buckets.clear(),
};
