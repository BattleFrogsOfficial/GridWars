// Test-bench replacement for shared/net.js: instead of a WebSocket to the Pi, each screen
// (an iframe) talks to the host page, which runs the game server code in the browser.
export function connect({ hello, onMessage, onStatus }) {
  const net = {
    offset: 0,
    serverNow: () => Date.now(),
    send(msg) { parent.postMessage({ inkcast: 'up', msg }, '*'); },
    close() {},
  };
  window.addEventListener('message', (e) => {
    if (e.source !== parent) return;
    const d = e.data;
    if (d?.inkcast === 'down') onMessage(d.msg);
    else if (d?.inkcast === 'hello?') net.send(hello());
  });
  onStatus?.(true);
  net.send(hello());
  return net;
}
