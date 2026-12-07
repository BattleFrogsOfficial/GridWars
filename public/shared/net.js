// Small WebSocket client with auto-reconnect and server clock sync.

export function connect({ hello, onMessage, onStatus }) {
  let ws, closedByUs = false, retry = 0;
  const net = {
    offset: 0,                         // serverTime ≈ Date.now() + offset
    serverNow: () => Date.now() + net.offset,
    send(msg) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); },
    close() { closedByUs = true; ws?.close(); },
  };
  let bestRtt = Infinity;

  function open() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${location.host}/ws`);
    ws.onopen = () => {
      retry = 0;
      bestRtt = Infinity;
      onStatus?.(true);
      net.send(hello());
      for (let i = 0; i < 5; i++) setTimeout(() => net.send({ t: 'ping', c: Date.now() }), i * 200);
    };
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      if (msg.t === 'pong') {
        const now = Date.now(), rtt = now - msg.c;
        if (rtt < bestRtt) { bestRtt = rtt; net.offset = msg.s - (msg.c + rtt / 2); }
        return;
      }
      onMessage(msg);
    };
    ws.onclose = () => {
      onStatus?.(false);
      if (closedByUs) return;
      setTimeout(open, Math.min(4000, 300 * 2 ** retry++));
    };
  }
  open();
  setInterval(() => net.send({ t: 'ping', c: Date.now() }), 10000);
  return net;
}
