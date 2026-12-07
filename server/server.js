// Inkcast server: serves the TV page (/tv) and the phone page (/), and runs the duel over WebSockets.
// Run on the Raspberry Pi with `npm start`; open http://localhost:3000/tv on the Pi's browser.

import http from 'node:http';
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
const PORT = +process.env.PORT || 3000;

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon',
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

function serveFile(res, base, rel) {
  const file = path.normalize(path.join(base, rel));
  if (!file.startsWith(base + path.sep)) { res.writeHead(403).end(); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found'); return; }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = decodeURIComponent(url.pathname);
  if (p === '/' || p === '/index.html') return serveFile(res, PUBLIC, 'phone/index.html');
  if (p === '/tv' || p === '/tv/') return serveFile(res, PUBLIC, 'tv/index.html');
  if (p === '/api/join') {
    const joinUrl = `http://${lanAddress()}:${PORT}/`;
    const svg = await QRCode.toString(joinUrl, { type: 'svg', margin: 1, color: { dark: '#1a0f2e', light: '#f4ecff' } });
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-cache' });
    return res.end(JSON.stringify({ url: joinUrl, svg }));
  }
  if (p.startsWith('/vendor/three/')) return serveFile(res, THREE, p.slice('/vendor/three/'.length));
  return serveFile(res, PUBLIC, p.slice(1));
});

// ---------- WebSockets ----------
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 512 * 1024 });
const clients = new Set();

function broadcast(msg) {
  const data = JSON.stringify(msg);
  for (const ws of clients) if (ws.readyState === 1) ws.send(data);
}

const game = new Game(broadcast);

wss.on('connection', (ws) => {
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
});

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
});
