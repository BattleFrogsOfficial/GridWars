// Inkcast server: serves the TV page (/tv) and the phone page, and runs the duel over WebSockets.
// Run on the Raspberry Pi with `npm start`; open http://localhost:3000/tv on the Pi's browser.
//
// Phones only allow the camera on HTTPS. If certs/server.crt exists (make it with
// tools/make-certs.sh) the game is also served over HTTPS on port 3443, and the plain-HTTP
// address phones scan becomes a setup page that hands out the certificate authority and then
// forwards to HTTPS. Without certificates everything runs on HTTP with touch controls only.

import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import QRCode from 'qrcode';
import { Game } from './game.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PUBLIC = path.join(ROOT, 'public');
const THREE = path.join(ROOT, 'node_modules', 'three', 'build');
const THREE_ADDONS = path.join(ROOT, 'node_modules', 'three', 'examples', 'jsm');
const MEDIAPIPE = path.join(ROOT, 'node_modules', '@mediapipe', 'tasks-vision');
const MODELS = path.join(ROOT, 'models');
const PORT = +process.env.PORT || 3000;
const HTTPS_PORT = +process.env.HTTPS_PORT || 3443;
const CERTS = path.join(ROOT, 'certs');
const TLS = fs.existsSync(path.join(CERTS, 'server.crt')) && fs.existsSync(path.join(CERTS, 'server.key'))
  ? { cert: fs.readFileSync(path.join(CERTS, 'server.crt')), key: fs.readFileSync(path.join(CERTS, 'server.key')) }
  : null;

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon',
  '.mjs': 'text/javascript; charset=utf-8', '.wasm': 'application/wasm', '.task': 'application/octet-stream',
  '.crt': 'application/x-x509-ca-cert', '.glb': 'model/gltf-binary', '.webp': 'image/webp', '.ttf': 'font/ttf',
};

function lanAddress() {
  if (process.env.PUBLIC_HOST) return process.env.PUBLIC_HOST;
  const candidates = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) candidates.push({ name, address: a.address });
  }
  // Prefer wifi/ethernet over docker/virtual bridges.
  candidates.sort((a, b) => /^(wlan|eth|en|wl)/.test(b.name) - /^(wlan|eth|en|wl)/.test(a.name));
  return candidates[0]?.address || 'localhost';
}

// Large vendored files (the hand-tracking engine is ~15 MB) are cached by the phone for a day.
function serveFile(res, base, rel, cache = 'no-cache') {
  const file = path.normalize(path.join(base, rel));
  if (!file.startsWith(base + path.sep)) { res.writeHead(403).end(); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found'); return; }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': cache });
    res.end(data);
  });
}

async function handleRequest(req, res) {
  const secure = !!req.socket.encrypted;
  const url = new URL(req.url, 'http://x');
  let p;
  try { p = decodeURIComponent(url.pathname); } catch { res.writeHead(400).end(); return; }
  if (p === '/' || p === '/index.html') {
    // Over plain HTTP with certificates available, phones land on the setup page first.
    return serveFile(res, PUBLIC, TLS && !secure ? 'setup/index.html' : 'phone/index.html');
  }
  if (p === '/play') return serveFile(res, PUBLIC, 'phone/index.html');      // touch-only, no camera
  if (p === '/ca.crt' && TLS) return serveFile(res, CERTS, 'ca.crt');
  if (p === '/api/info') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-cache', 'access-control-allow-origin': '*' });
    return res.end(JSON.stringify({ https: TLS ? HTTPS_PORT : null }));
  }
  if (p === '/tv' || p === '/tv/') return serveFile(res, PUBLIC, 'tv/index.html');
  if (p === '/api/join') {
    const joinUrl = `http://${lanAddress()}:${PORT}/`;
    const svg = await QRCode.toString(joinUrl, { type: 'svg', margin: 1, color: { dark: '#1a0f2e', light: '#f4ecff' } });
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-cache' });
    return res.end(JSON.stringify({ url: joinUrl, svg }));
  }
  if (p.startsWith('/vendor/three/addons/')) return serveFile(res, THREE_ADDONS, p.slice('/vendor/three/addons/'.length));
  if (p.startsWith('/vendor/three/')) return serveFile(res, THREE, p.slice('/vendor/three/'.length));
  if (p === '/vendor/mediapipe/vision_bundle.mjs') return serveFile(res, MEDIAPIPE, 'vision_bundle.mjs', 'max-age=86400');
  if (p.startsWith('/vendor/mediapipe/wasm/')) return serveFile(res, MEDIAPIPE, p.slice('/vendor/mediapipe/'.length), 'max-age=86400');
  if (p === '/models/hand_landmarker.task') return serveFile(res, MODELS, 'hand_landmarker.task', 'max-age=86400');
  return serveFile(res, PUBLIC, p.slice(1));
}

const server = http.createServer(handleRequest);
const secureServer = TLS ? https.createServer(TLS, handleRequest) : null;

// ---------- WebSockets ----------
const clients = new Set();

function broadcast(msg) {
  const data = JSON.stringify(msg);
  for (const ws of clients) if (ws.readyState === 1) ws.send(data);
}

const game = new Game(broadcast);

function onConnection(ws) {
  clients.add(ws);
  ws.slot = -1;
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    if (msg.t === 'hello') {
      ws.role = msg.role === 'tv' ? 'tv' : 'phone';
      if (ws.role === 'phone') {
        const id = String(msg.id || '').slice(0, 64);
        // Only one live socket per player id; an older tab for the same player is closed.
        for (const other of clients) if (other !== ws && other.playerId === id && other.slot !== -1) { other.slot = -1; other.close(); }
        ws.playerId = id;
        ws.slot = game.join(id, msg.name);
      }
      ws.send(JSON.stringify({ t: 'welcome', slot: ws.slot }));
      ws.send(JSON.stringify(game.snapshot()));
      return;
    }
    if (msg.t === 'ping') { ws.send(JSON.stringify({ t: 'pong', c: msg.c, s: Date.now() })); return; }
    if (ws.role === 'tv') {
      if (msg.t === 'reset') game.resetToLobby();
      return;
    }
    if (ws.slot !== -1) game.handle(ws.slot, msg);
  });
  ws.on('close', () => {
    clients.delete(ws);
    if (ws.slot !== -1) game.leave(ws.slot);
  });
}
for (const srv of [server, secureServer]) {
  if (srv) new WebSocketServer({ server: srv, path: '/ws', maxPayload: 512 * 1024 }).on('connection', onConnection);
}

// Drop dead connections (phone locked / wifi lost) so their slot shows as disconnected.
setInterval(() => {
  for (const ws of clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 5000);

server.listen(PORT, () => {
  console.log(`Inkcast running.\n  TV:     http://localhost:${PORT}/tv\n  Phones: http://${lanAddress()}:${PORT}/`);
  if (!TLS) console.log('  No certificates: phones get touch controls only. Run tools/make-certs.sh for camera mode.');
});
secureServer?.listen(HTTPS_PORT, () => {
  console.log(`  HTTPS:  https://${lanAddress()}:${HTTPS_PORT}/  (camera mode; the setup page above forwards here)`);
});
