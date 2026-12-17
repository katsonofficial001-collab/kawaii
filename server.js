'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { WebSocketServer } = require('ws');
const pty = require('node-pty');

// ---------- config ----------
const PORT = parseInt(process.env.PORT, 10) || 3000;
let HOME = process.env.TERM_HOME || process.env.HOME || '/root';
const SHELL = process.env.TERM_SHELL || '/bin/bash';
const RCFILE = '/opt/kawaii/bashrc';
const MAX_SESSIONS = 12;
const BUFFER_LIMIT = 200000;            // characters of output kept for reattach
const DETACHED_TTL = 12 * 60 * 60 * 1000; // kill shells nobody has watched for 12h
const COOKIE = 'kt_auth';
const LOGIN_AGE = 30 * 24 * 60 * 60 * 1000;

try {
  fs.mkdirSync(HOME, { recursive: true });
  fs.accessSync(HOME, fs.constants.W_OK);
} catch (_) {
  HOME = os.tmpdir(); // e.g. non-root hosts like Heroku
}

let PASSWORD = process.env.TERM_PASSWORD;
if (!PASSWORD) {
  PASSWORD = crypto.randomBytes(9).toString('base64url');
  console.log('\n==========================================================');
  console.log(' TERM_PASSWORD is not set, so a temporary one was made:');
  console.log('   ' + PASSWORD);
  console.log(' Set TERM_PASSWORD in your Railway variables to keep your own.');
  console.log('==========================================================\n');
}
const SECRET = process.env.SESSION_SECRET ||
  crypto.createHash('sha256').update('kt-secret:' + PASSWORD).digest('hex');

// ---------- auth helpers ----------
const sign = (v) => crypto.createHmac('sha256', SECRET).update(v).digest('base64url');

function makeToken() {
  const exp = String(Date.now() + LOGIN_AGE);
  return exp + '.' + sign(exp);
}

function validToken(token) {
  if (!token) return false;
  const i = token.indexOf('.');
  if (i < 1) return false;
  const exp = token.slice(0, i);
  const given = Buffer.from(token.slice(i + 1));
  const wanted = Buffer.from(sign(exp));
  if (given.length !== wanted.length || !crypto.timingSafeEqual(given, wanted)) return false;
  return Number(exp) > Date.now();
}

function getCookie(req, name) {
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) {
      try { return decodeURIComponent(part.slice(i + 1).trim()); } catch (_) { return null; }
    }
  }
  return null;
}

const authed = (req) => validToken(getCookie(req, COOKIE));

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function cookieHeader(req, value, maxAgeSec) {
  const secure = req.secure || req.headers['x-forwarded-proto'] === 'https';
  return `${COOKIE}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSec}${secure ? '; Secure' : ''}`;
}

const fails = new Map(); // ip -> { n, until }

// ---------- login page ----------
function loginPage(message) {
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#2a2136">
<title>kawaii terminal</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  html, body { height: 100%; margin: 0; }
  body {
    display: grid; place-items: center; padding: 20px;
    background: #2a2136; color: #f3e8ff;
    font-family: ui-monospace, "JetBrains Mono", Menlo, Consolas, monospace;
  }
  form {
    width: 100%; max-width: 340px; padding: 28px 24px;
    background: #352a45; border: 2px solid #ff9ecb; border-radius: 22px;
    display: flex; flex-direction: column; gap: 14px; text-align: center;
  }
  .face { font-size: 30px; color: #ff9ecb; margin: 0; }
  h1 { font-size: 17px; margin: 0; font-weight: 600; color: #ffd6e8; }
  input {
    font: inherit; font-size: 16px; padding: 12px 14px; border-radius: 14px;
    border: 2px solid #6b4c8a; background: #2a2136; color: #f3e8ff; outline: none;
  }
  input:focus-visible { border-color: #ff9ecb; }
  button {
    font: inherit; font-size: 16px; font-weight: 600; padding: 12px; border-radius: 14px;
    border: 0; background: #ff9ecb; color: #2a2136; cursor: pointer;
  }
  button:focus-visible { outline: 3px solid #d7a8ff; outline-offset: 2px; }
  .msg { min-height: 1.2em; margin: 0; font-size: 14px; color: #ffb3c6; }
</style></head>
<body>
<form method="post" action="/login">
  <p class="face">(｡•ᴗ•｡)</p>
  <h1>kawaii terminal</h1>
  <input type="password" name="password" placeholder="password" autocomplete="current-password" autofocus required>
  <button type="submit">Log in</button>
  <p class="msg">${message || ''}</p>
</form>
</body></html>`;
}

// ---------- http app ----------
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);

app.use((req, res, next) => {
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

app.get('/health', (req, res) => res.type('text').send('ok'));

app.get('/login', (req, res) => {
  if (authed(req)) return res.redirect('/');
  res.setHeader('Cache-Control', 'no-store');
  res.send(loginPage(''));
});

app.post('/login', express.urlencoded({ extended: false, limit: '4kb' }), (req, res) => {
  const ip = req.ip;
  const f = fails.get(ip) || { n: 0, until: 0 };
  res.setHeader('Cache-Control', 'no-store');
  if (f.until > Date.now()) {
    return res.status(429).send(loginPage('Too many tries. Wait a few minutes (；ω；)'));
  }
  if (safeEqual(String((req.body && req.body.password) || ''), PASSWORD)) {
    fails.delete(ip);
    res.setHeader('Set-Cookie', cookieHeader(req, makeToken(), Math.floor(LOGIN_AGE / 1000)));
    return res.redirect('/');
  }
  f.n += 1;
  if (f.n >= 5) { f.until = Date.now() + 5 * 60 * 1000; f.n = 0; }
  fails.set(ip, f);
  res.status(401).send(loginPage('Wrong password (╥﹏╥)'));
});

// Everything below needs a login
app.use((req, res, next) => {
  if (authed(req)) return next();
  if (req.method === 'GET' && !req.path.startsWith('/api') && req.accepts('html')) {
    return res.redirect('/login');
  }
  res.status(401).end();
});

app.get('/logout', (req, res) => {
  res.setHeader('Set-Cookie', cookieHeader(req, '', 0));
  res.redirect('/login');
});

app.get('/api/me', (req, res) => res.json({ ok: true }));

const nm = (...p) => path.join(__dirname, 'node_modules', ...p);
app.get('/vendor/xterm.js', (req, res) => res.sendFile(nm('@xterm', 'xterm', 'lib', 'xterm.js')));
app.get('/vendor/xterm.css', (req, res) => res.sendFile(nm('@xterm', 'xterm', 'css', 'xterm.css')));
app.get('/vendor/addon-fit.js', (req, res) => res.sendFile(nm('@xterm', 'addon-fit', 'lib', 'addon-fit.js')));
app.get('/vendor/addon-web-links.js', (req, res) => res.sendFile(nm('@xterm', 'addon-web-links', 'lib', 'addon-web-links.js')));

app.get('/manifest.json', (req, res) => {
  res.json({
    name: 'kawaii terminal',
    short_name: 'terminal',
    start_url: '/',
    display: 'standalone',
    background_color: '#2a2136',
    theme_color: '#2a2136'
  });
});

app.use(express.static(path.join(__dirname, 'public'), { index: 'index.html', maxAge: 0 }));

// ---------- terminal sessions ----------
const sessions = new Map(); // id -> { id, pty, buf[], size, clients:Set, last }
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

function createSession(id, cols, rows) {
  const env = Object.assign({}, process.env, {
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    HOME,
    SHELL,
    USER: os.userInfo().username,
    LANG: 'C.UTF-8',
    LC_ALL: 'C.UTF-8',
    PIP_BREAK_SYSTEM_PACKAGES: '1'
  });
  delete env.TERM_PASSWORD;
  delete env.SESSION_SECRET;

  const args = fs.existsSync(RCFILE) ? ['--rcfile', RCFILE, '-i'] : ['-i'];
  const p = pty.spawn(SHELL, args, { name: 'xterm-256color', cols, rows, cwd: HOME, env });

  const s = { id, pty: p, buf: [], size: 0, clients: new Set(), last: Date.now() };

  p.onData((d) => {
    s.buf.push(d);
    s.size += d.length;
    while (s.size > BUFFER_LIMIT && s.buf.length > 1) s.size -= s.buf.shift().length;
    for (const c of s.clients) if (c.readyState === 1) c.send(d);
  });

  p.onExit(() => {
    sessions.delete(id);
    for (const c of s.clients) { try { c.close(4001, 'exited'); } catch (_) {} }
  });

  sessions.set(id, s);
  return s;
}

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });

server.on('upgrade', (req, socket, head) => {
  const reject = (line) => { socket.write(`HTTP/1.1 ${line}\r\nConnection: close\r\n\r\n`); socket.destroy(); };
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch (_) { return reject('400 Bad Request'); }
  if (url.pathname !== '/ws') return reject('404 Not Found');
  if (!authed(req)) return reject('401 Unauthorized');
  const origin = req.headers.origin;
  if (origin) {
    let ok = false;
    try { ok = new URL(origin).host === req.headers.host; } catch (_) {}
    if (!ok) return reject('403 Forbidden');
  }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req, url));
});

wss.on('connection', (ws, req, url) => {
  const sid = url.searchParams.get('sid') || '';
  const cols = clamp(parseInt(url.searchParams.get('cols'), 10) || 80, 10, 500);
  const rows = clamp(parseInt(url.searchParams.get('rows'), 10) || 24, 4, 200);

  if (!/^[A-Za-z0-9_-]{6,64}$/.test(sid)) return ws.close(4000, 'bad session id');

  let s = sessions.get(sid);
  if (!s) {
    if (sessions.size >= MAX_SESSIONS) return ws.close(4002, 'too many sessions');
    s = createSession(sid, cols, rows);
  } else {
    try { s.pty.resize(cols, rows); } catch (_) {}
  }

  s.clients.add(ws);
  s.last = Date.now();
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  if (s.buf.length) ws.send(s.buf.join(''));

  ws.on('message', (data) => {
    let m;
    try { m = JSON.parse(data.toString()); } catch (_) { return; }
    s.last = Date.now();
    if (m.t === 'i' && typeof m.d === 'string') {
      s.pty.write(m.d.slice(0, 100000));
    } else if (m.t === 'r') {
      const c = clamp(parseInt(m.cols, 10) || 80, 10, 500);
      const r = clamp(parseInt(m.rows, 10) || 24, 4, 200);
      try { s.pty.resize(c, r); } catch (_) {}
    } else if (m.t === 'kill') {
      try { s.pty.kill(); } catch (_) {}
    }
  });

  ws.on('close', () => { s.clients.delete(ws); s.last = Date.now(); });
  ws.on('error', () => {});
});

// keep connections alive through proxies and flaky mobile networks
setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) { ws.terminate(); continue; }
    ws.isAlive = false;
    try { ws.ping(); } catch (_) {}
  }
}, 25000);

// clean up shells nobody has used for a long time
setInterval(() => {
  const now = Date.now();
  for (const s of sessions.values()) {
    if (s.clients.size === 0 && now - s.last > DETACHED_TTL) {
      try { s.pty.kill(); } catch (_) {}
    }
  }
}, 10 * 60 * 1000);

function shutdown() {
  for (const s of sessions.values()) { try { s.pty.kill(); } catch (_) {} }
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

server.listen(PORT, '0.0.0.0', () => {
  console.log(`kawaii terminal listening on :${PORT}`);
});
