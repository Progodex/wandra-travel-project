const express = require('express');
const router = express.Router();
// TODO: Removed mysql require - MongoDB migration
// const db = require('../db/mysql.js');

// ================= SIGNUP =================
router.post('/signup', (req, res) => {
  console.log("🔥 Signup hit:", req.body);

  const name = req.body.full_name;   // ✅ FORCE READ
  const email = req.body.email;
  const password = req.body.password;

  console.log(name, email, password);

  if (!name || !email || !password) {
    return res.json({ success: false, message: "Missing fields" });
  }

// TODO: Replace with MongoDB user.create()
  res.json({ success: false, message: "Auth backend migration in progress" });
});

// ================= LOGIN =================
router.post('/login', (req, res) => {
  const { full_name, email, password } = req.body;
const name = full_name;

// TODO: Replace with MongoDB User.findOne()
  res.json({ success: false, message: "Auth backend migration in progress" });
});
// ================= LOGOUT =================
router.post('/logout', (req, res) => {
  req.session.destroy((err) => {
    if (err) {
      return res.status(500).json({ error: 'Logout failed' });
    }
    res.clearCookie('connect.sid');
    res.json({ success: true });
  });
});


// ================= CURRENT USER =================
router.get('/me', (req, res) => {
  if (!req.session.user) {
    return res.status(401).json({ error: 'Not logged in' });
  }

  res.json({
    user: req.session.user
  });
});

module.exports = router;