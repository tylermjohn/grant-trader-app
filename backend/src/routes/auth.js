const express = require('express');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const db = require('../database');
const { isAdminUsername } = require('../middleware/auth');
const { loginLimiters, registerLimiters } = require('../middleware/rateLimit');

const router = express.Router();

const USERNAME_PATTERN = /^[A-Za-z0-9_.-]{3,30}$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function issueToken(userId) {
  return jwt.sign({ userId }, process.env.JWT_SECRET, { expiresIn: '30d' });
}

function publicUser(user) {
  return {
    id: user.id,
    username: user.username,
    email: user.email,
    is_admin: isAdminUsername(user.username),
  };
}

router.post('/register', registerLimiters, async (req, res) => {
  const username = typeof req.body.username === 'string' ? req.body.username.trim() : '';
  const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body.password === 'string' ? req.body.password : '';

  if (!username || !email || !password) {
    return res.status(400).json({ error: 'All fields are required' });
  }
  if (!USERNAME_PATTERN.test(username)) {
    return res.status(400).json({
      error: 'Username must be 3-30 characters: letters, numbers, dots, dashes or underscores',
    });
  }
  if (email.length > 254 || !EMAIL_PATTERN.test(email)) {
    return res.status(400).json({ error: 'Please enter a valid email address' });
  }
  if (password.length < 8 || password.length > 200) {
    return res.status(400).json({ error: 'Password must be at least 8 characters' });
  }

  db.get(
    'SELECT username, email FROM users WHERE username = ? COLLATE NOCASE OR email = ? COLLATE NOCASE',
    [username, email],
    async (err, existing) => {
      if (err) {
        return res.status(500).json({ error: 'Registration failed' });
      }
      if (existing) {
        const field = existing.username.toLowerCase() === username.toLowerCase() ? 'username' : 'email';
        return res.status(400).json({ error: `That ${field} is already registered` });
      }

      try {
        const passwordHash = await bcrypt.hash(password, 10);
        db.run(
          'INSERT INTO users (username, email, password_hash) VALUES (?, ?, ?)',
          [username, email, passwordHash],
          function onInsert(insertErr) {
            if (insertErr) {
              if (insertErr.message.includes('UNIQUE')) {
                return res.status(400).json({ error: 'Username or email already exists' });
              }
              return res.status(500).json({ error: 'Registration failed' });
            }
            const user = { id: this.lastID, username, email };
            res.status(201).json({ token: issueToken(user.id), user: publicUser(user) });
          }
        );
      } catch (hashErr) {
        res.status(500).json({ error: 'Registration failed' });
      }
    }
  );
});

// Log in with either username or email.
router.post('/login', loginLimiters, (req, res) => {
  const login = typeof req.body.username === 'string' ? req.body.username.trim() : '';
  const password = typeof req.body.password === 'string' ? req.body.password : '';

  if (!login || !password) {
    return res.status(400).json({ error: 'Username and password are required' });
  }

  db.get(
    'SELECT * FROM users WHERE username = ? COLLATE NOCASE OR email = ? COLLATE NOCASE',
    [login, login],
    async (err, user) => {
      if (err) {
        return res.status(500).json({ error: 'Login failed' });
      }
      if (!user) {
        return res.status(401).json({ error: 'Invalid username or password' });
      }
      try {
        const validPassword = await bcrypt.compare(password, user.password_hash);
        if (!validPassword) {
          return res.status(401).json({ error: 'Invalid username or password' });
        }
        res.json({ token: issueToken(user.id), user: publicUser(user) });
      } catch (compareErr) {
        res.status(500).json({ error: 'Login failed' });
      }
    }
  );
});

module.exports = router;
