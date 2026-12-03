#!/usr/bin/env python3
"""Serves this folder over HTTP for local use.

The app is plain static files; any web server works. This one only adds a
header that stops the browser from caching, which is convenient while editing.

Usage: python3 serve.py [port]
"""

import functools
import http.server
import os
import sys


class Handler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
    root = os.path.dirname(os.path.abspath(__file__))
    handler = functools.partial(Handler, directory=root)
    with http.server.ThreadingHTTPServer(("", port), handler) as httpd:
        print(f"KnotPortal: http://localhost:{port}/  (tests: /test.html)")
        httpd.serve_forever()


if __name__ == "__main__":
    main()
