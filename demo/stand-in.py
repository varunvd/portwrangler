#!/usr/bin/env python3
"""A stand-in for a Python dev server (uvicorn) in the demo recordings. See demo/README.md."""
import http.server
import os
import signal
import sys

args = sys.argv[1:]
port = int(args[args.index("--port") + 1]) if "--port" in args else int(os.environ.get("PORT", "8000"))
host = os.environ.get("DEMO_HOST", "127.0.0.1")
# Random bytes, so the memory really counts towards the process's resident size and
# the operating system cannot compress it away while the server sits idle.
held = os.urandom(int(os.environ.get("DEMO_RSS_MB", "0")) * 1024 * 1024)


class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def do_GET(self):
        body = b'{"status":"ok"}'
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
server = http.server.ThreadingHTTPServer((host, port), Handler)
server.daemon_threads = True
print(os.environ.get("DEMO_BANNER", f"INFO:     Uvicorn running on http://{host}:{port}"), flush=True)
server.serve_forever()
