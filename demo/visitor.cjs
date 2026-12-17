// Keeps connections open to the demo's busy servers, the way a browser tab or an
// app using a database would. Servers with no connections look forgotten.
'use strict';
const net = require('node:net');

const host = process.env.DEMO_HOST || '127.0.0.1';
const ports = (process.env.DEMO_VISIT || '').split(',').filter(Boolean).map(Number);

function visit(port) {
  const socket = net.connect(port, host);
  socket.setKeepAlive(true);
  socket.on('error', () => {});
  socket.on('close', () => setTimeout(() => visit(port), 200));
}
// Two connections each, so a reconnect never leaves a server looking idle.
for (const port of ports) {
  visit(port);
  setTimeout(() => visit(port), 500);
}
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => process.exit(0));
setInterval(() => {}, 1 << 30);
