require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const fs = require('fs');
const path = require('path');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { v4: uuidv4 } = require('uuid');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;
const USERS_FILE = path.join(__dirname, 'users.json');
const MSGS_FILE = path.join(__dirname, 'messages.json');

function readJSON(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf-8')); } catch { return []; }
}
function writeJSON(file, data) {
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

if (!fs.existsSync(USERS_FILE)) writeJSON(USERS_FILE, []);
if (!fs.existsSync(MSGS_FILE)) writeJSON(MSGS_FILE, []);

app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));
app.use(session({
  secret: process.env.SESSION_SECRET || 'online-com-secret-key-2024',
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax', secure: false, maxAge: 24 * 60 * 60 * 1000 }
}));
app.use(express.static(path.join(__dirname, 'public')));

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, max: 30,
  message: { error: 'Too many attempts. Try again later.' },
  standardHeaders: true, legacyHeaders: false
});

const apiLimiter = rateLimit({
  windowMs: 1 * 60 * 1000, max: 120,
  message: { error: 'Too many requests.' },
  standardHeaders: true, legacyHeaders: false
});

app.post('/api/signup', authLimiter, async (req, res) => {
  const { username, email, password, phone } = req.body;

  if (!username || !email || !password) {
    return res.json({ error: 'Username, email, and password required' });
  }
  if (username.trim().length < 2) return res.json({ error: 'Username too short' });
  if (password.length < 4) return res.json({ error: 'Password must be at least 4 characters' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.json({ error: 'Invalid email format' });
  const users = readJSON(USERS_FILE);
  if (users.find(u => u.email === email)) return res.json({ error: 'Email already registered' });
  const hashed = bcrypt.hashSync(password, 10);
  const user = {
    id: uuidv4(), username: username.trim(), email,
    password: hashed, phone: phone || '', online: true, createdAt: Date.now()
  };
  users.push(user);
  writeJSON(USERS_FILE, users);
  req.session.userId = user.id;
  res.json({ success: true, user: { id: user.id, username: user.username, email: user.email } });
});

app.post('/api/login', authLimiter, async (req, res) => {
  const { loginId, password } = req.body;
  if (!loginId || !password) return res.json({ error: 'Email/Username and password required' });
  const users = readJSON(USERS_FILE);
  const user = users.find(u => u.email === loginId || u.username === loginId || u.phone === loginId);
  if (!user) return res.json({ error: 'Account not found. Sign up first.' });
  if (!bcrypt.compareSync(password, user.password)) return res.json({ error: 'Wrong password' });

  user.online = true;
  writeJSON(USERS_FILE, users);
  req.session.userId = user.id;
  res.json({ success: true, user: { id: user.id, username: user.username, email: user.email } });
});

app.get('/api/me', apiLimiter, (req, res) => {
  if (!req.session.userId) return res.json({ error: 'Not logged in' });
  const users = readJSON(USERS_FILE);
  const user = users.find(u => u.id === req.session.userId);
  if (!user) return res.json({ error: 'User not found' });
  res.json({ user: { id: user.id, username: user.username, email: user.email } });
});

app.get('/api/users', apiLimiter, (req, res) => {
  if (!req.session.userId) return res.json({ error: 'Not logged in' });
  const users = readJSON(USERS_FILE);
  res.json({ users: users.map(u => ({ id: u.id, username: u.username, online: u.online })) });
});

app.get('/api/messages/:room', apiLimiter, (req, res) => {
  if (!req.session.userId) return res.json({ error: 'Not logged in' });
  const msgs = readJSON(MSGS_FILE);
  res.json({ messages: msgs.filter(m => m.room === req.params.room).slice(-100) });
});

app.get('/chat', (req, res) => {
  if (!req.session.userId) return res.redirect('/');
  res.sendFile(path.join(__dirname, 'public', 'chat.html'));
});

app.get('/logout', (req, res) => {
  if (req.session.userId) {
    const users = readJSON(USERS_FILE);
    const user = users.find(u => u.id === req.session.userId);
    if (user) { user.online = false; writeJSON(USERS_FILE, users); }
  }
  req.session.destroy(() => { res.redirect('/'); });
});

app.use((req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

const onlineUsers = {};

io.on('connection', (socket) => {
  let currentUserId = null;

  socket.on('user-online', (userId) => {
    currentUserId = userId;
    onlineUsers[userId] = socket.id;
    const users = readJSON(USERS_FILE);
    const user = users.find(u => u.id === userId);
    if (user) { user.online = true; writeJSON(USERS_FILE, users); }
    io.emit('online-users', Object.keys(onlineUsers));
  });

  socket.on('join-world', () => {
    socket.join('world');
  });

  socket.on('world-message', (data) => {
    const users = readJSON(USERS_FILE);
    const user = users.find(u => u.id === data.userId);
    if (!user) return;
    if (typeof data.text !== 'string' || !data.text.trim() || data.text.length > 2000) return;
    const createdAt = Date.now();
    const msg = {
      id: uuidv4(), room: 'world', userId: user.id,
      username: user.username, text: data.text.trim(), createdAt,
      time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    };
    const msgs = readJSON(MSGS_FILE);
    msgs.push(msg);
    writeJSON(MSGS_FILE, msgs);
    io.to('world').emit('world-message', msg);
  });

  socket.on('join-private', (data) => {
    socket.join(data.room);
  });

  socket.on('private-message', (data) => {
    const users = readJSON(USERS_FILE);
    const user = users.find(u => u.id === data.userId);
    if (!user) return;
    if (typeof data.text !== 'string' || !data.text.trim() || data.text.length > 2000) return;
    const createdAt = Date.now();
    const msg = {
      id: uuidv4(), room: data.room, userId: user.id,
      username: user.username, text: data.text.trim(), createdAt,
      time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    };
    const msgs = readJSON(MSGS_FILE);
    msgs.push(msg);
    writeJSON(MSGS_FILE, msgs);
    io.to(data.room).emit('private-message', msg);
  });

  socket.on('typing', (data) => {
    socket.to(data.room).emit('typing', { userId: currentUserId, room: data.room });
  });

  socket.on('stop-typing', (data) => {
    socket.to(data.room).emit('stop-typing', data);
  });

  socket.on('disconnect', () => {
    if (currentUserId) {
      delete onlineUsers[currentUserId];
      const users = readJSON(USERS_FILE);
      const user = users.find(u => u.id === currentUserId);
      if (user) { user.online = false; writeJSON(USERS_FILE, users); }
      io.emit('online-users', Object.keys(onlineUsers));
    }
  });
});

function cleanOldMessages() {
  const msgs = readJSON(MSGS_FILE);
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  const filtered = msgs.filter(m => (m.createdAt || 0) > cutoff);
  if (filtered.length < msgs.length) {
    writeJSON(MSGS_FILE, filtered);
  }
}

setInterval(cleanOldMessages, 60 * 60 * 1000);
cleanOldMessages();

server.listen(PORT, () => {
  console.log(`\n========================================`);
  console.log(`  Online.com - World Chat`);
  console.log(`  http://localhost:${PORT}`);
  console.log(`  Messages auto-delete after 24 hours`);
  console.log(`========================================\n`);
});
