
const express = require('express');
const path = require('path');

const app = express();

// 🔥 IMPORTANT LINE
app.use(express.static(path.resolve(__dirname, '../wandra/views')));

const cookieParser = require('cookie-parser');
const db = require('../db/mongo-database');

app.use(express.json());
app.use(cookieParser());
app.use(express.static(path.join(__dirname, '../public')));

// pages
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, '../wandra/views/home.html'));
});

app.get('/signup', (req, res) => {
  res.sendFile(path.join(__dirname, '../wandra/views/signup.html'));
});

app.get('/login', (req, res) => {
  res.sendFile(path.join(__dirname, '../wandra/views/login.html'));
});

// signup
app.post('/api/signup', async (req, res) => {
  console.log("BODY:", req.body); // 👈 DEBUG

  try {
    const { name, email, password } = req.body;

    console.log(name, email, password); // 👈 DEBUG

    const user = await db.createUser({
      name,
      email,
      password
    });

    res.json({ success: true, user });

  } catch (err) {
    console.error("SIGNUP ERROR:", err); // 👈 IMPORTANT
    res.status(500).json({ error: err.message });
  }
});

// login
app.post('/api/login', async (req, res) => {
  console.log("🔥 LOGIN BODY:", req.body);

  try {
    const { email, password } = req.body;

    const user = await db.getUserByEmail(email);
    console.log("USER FROM DB:", user);

    if (!user) {
      return res.status(400).json({ error: "User not found" });
    }

    if (!require('../db/mongo-database').verifyPassword(password, user.password)) {
      return res.status(400).json({ error: "Invalid password" });
    }

    console.log("✅ LOGIN SUCCESS");
    res.json({ success: true, user });

  } catch (err) {
    console.error("❌ LOGIN ERROR:", err);
    res.status(500).json({ error: err.message });
  }
});

// start server
app.listen(3000, () => {
  console.log('🔥 Server running at http://localhost:3000');
});