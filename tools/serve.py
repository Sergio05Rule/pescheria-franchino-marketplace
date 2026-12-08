"""Local preview server for web/, with caching turned off.

Python's plain http.server sends Last-Modified and no Cache-Control, so Chrome
happily reuses a stale app.css or app.js and edits appear not to have landed.
Every response here says no-store, which is what you want while developing and
is why this exists instead of `python3 -m http.server`.

It also serves config.js with `apiUrl` blanked, which forces demo mode locally.
That is not a testing convenience, it is a safety property: a page opened on
127.0.0.1 must never be able to write a real order into the owner's sheet or a
real price into his catalogue. Today the Worker would refuse it anyway
(ALLOWED_ORIGIN, plus the server-side Origin check), but that is one config
line away from being untrue, and the failure would be silent and in production
data. Blanking it here makes a local mistake impossible instead of unlikely —
and it is also what the browser suite needs, since it tests the demo paths.

Usage (via tools/serve.sh):  python3 -I tools/serve.py <port> <bind> <root>
"""
import os
import re
import sys
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

CONFIG = "/assets/js/config.js"


class NoCacheHandler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store, must-revalidate")
        self.send_header("Pragma", "no-cache")
        self.send_header("Expires", "0")
        super().end_headers()

    def do_GET(self):
        # The query string is the cache buster (?v=13), so it is stripped before
        # matching: the page, the service worker and the harness all ask for
        # this file with different suffixes.
        percorso = self.path.split("?", 1)[0]
        if percorso.endswith(CONFIG):
            return self.config_in_demo(percorso)
        return super().do_GET()

    def config_in_demo(self, percorso):
        try:
            with open(self.translate_path(percorso), encoding="utf-8") as f:
                testo = f.read()
        except OSError:
            return self.send_error(404)
        testo, n = re.subn(r"(?m)^(\s*apiUrl:\s*)'[^']*'", r"\1''", testo)
        if n != 1:
            # Fail loudly: silently serving the production endpoint to a local
            # page is the one outcome this function exists to prevent.
            return self.send_error(
                500, "apiUrl non trovato in config.js: non posso forzare la demo")
        dati = testo.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/javascript; charset=utf-8")
        self.send_header("Content-Length", str(len(dati)))
        self.end_headers()
        self.wfile.write(dati)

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
