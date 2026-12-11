const jwt = require('jsonwebtoken');
const db = require('../database');

// Usernames (comma-separated, case-insensitive) allowed to use the Admin
// tools: merging, splitting and re-linking organizations, and imports.
function isAdminUsername(username) {
  const admins = (process.env.ADMIN_USERNAMES || '')
    .split(',')
    .map((u) => u.trim().toLowerCase())
    .filter(Boolean);
  return !!username && admins.includes(username.toLowerCase());
}

const authMiddleware = (req, res, next) => {
  const token = req.headers.authorization?.split(' ')[1];

  if (!token) {
    return res.status(401).json({ error: 'No token provided' });
  }

  let decoded;
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET);
  } catch (error) {
    return res.status(401).json({ error: 'Invalid token' });
  }

  // The account must still exist (tokens outlive deleted accounts).
  db.get('SELECT id, username FROM users WHERE id = ?', [decoded.userId], (err, user) => {
    if (err) {
      return res.status(500).json({ error: 'Authentication failed' });
    }
    if (!user) {
      return res.status(401).json({ error: 'Account not found' });
    }
    req.userId = user.id;
    req.user = user;
    req.isAdmin = isAdminUsername(user.username);
    next();
  });
};

// Use after authMiddleware.
const requireAdmin = (req, res, next) => {
  if (!req.isAdmin) {
    return res.status(403).json({ error: 'Admin access required' });
  }
  next();
};

module.exports = authMiddleware;
module.exports.requireAdmin = requireAdmin;
module.exports.isAdminUsername = isAdminUsername;
