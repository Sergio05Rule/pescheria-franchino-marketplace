"""Local preview server for web/, with caching turned off.

Python's plain http.server sends Last-Modified and no Cache-Control, so Chrome
happily reuses a stale app.css or app.js and edits appear not to have landed.
Every response here says no-store, which is what you want while developing and
is why this exists instead of `python3 -m http.server`.

Usage (via tools/serve.sh):  python3 -I tools/serve.py <port> <bind> <root>
"""
import os
import sys
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer


class NoCacheHandler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store, must-revalidate")
        self.send_header("Pragma", "no-cache")
        self.send_header("Expires", "0")
        super().end_headers()

    # One line per request is enough; the default logs are noisy.
    def log_message(self, fmt, *args):
        sys.stderr.write("  %s %s\n" % (self.command, self.path))


def main():
    port = int(sys.argv[1])
    bind = sys.argv[2]
    root = sys.argv[3]
    os.chdir(root)
    handler = partial(NoCacheHandler, directory=root)
    with ThreadingHTTPServer((bind, port), handler) as httpd:
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
