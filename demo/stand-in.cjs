// A stand-in for a heavy dev server (next dev, vite, storybook, ...) in the demo
// recordings. See demo/README.md. It listens on $PORT, holds about $DEMO_RSS_MB of
// memory the way a real dev server would, and prints a start-up line.
'use strict';
const { randomFillSync } = require('node:crypto');
const http = require('node:http');

/** The port from -p N, --port N or --port=N, as the real tools take it. */
function portFromArgs(args) {
  for (let i = 0; i < args.length; i++) {
    const inline = /^--port=(\d+)$/.exec(args[i]);
    if (inline) return Number(inline[1]);
    if ((args[i] === '-p' || args[i] === '--port') && args[i + 1]) return Number(args[i + 1]);
  }
  return NaN;
}

// A real binary such as hugo shows its own command line, not "node .../stand-in": take it on.
if (process.env.DEMO_PROCESS_TITLE) process.title = process.env.DEMO_PROCESS_TITLE;

const port = portFromArgs(process.argv.slice(2)) || Number(process.env.PORT) || 3000;
const host = process.env.DEMO_HOST || '127.0.0.1';
const megabytes = Number(process.env.DEMO_RSS_MB || 0);
const banner = process.env.DEMO_BANNER || `ready on http://localhost:${port}`;

// Random bytes, so the memory really counts towards the process's resident size and
// the operating system cannot compress it away while the server sits idle.
globalThis.demoMemory = Array.from({ length: megabytes }, () =>
  randomFillSync(Buffer.allocUnsafe(1024 * 1024)),
);

const server = http.createServer((_req, res) => {
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.end(`<!doctype html><title>${process.env.DEMO_TITLE || 'dev server'}</title><p>${banner}</p>`);
});
// Keep idle connections (an open browser tab) for as long as the client wants.
server.requestTimeout = 0;
server.headersTimeout = 0;
server.keepAliveTimeout = 0;
server.listen(port, host, () => console.log(banner));
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => process.exit(0));
