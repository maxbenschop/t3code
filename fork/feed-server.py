#!/usr/bin/env python3
"""Serves the local update feed to the installed app, on this machine only.

Deliberately standard-library Python rather than the checkout's own tooling: the feed has to
answer while the checkout is mid-merge or has no dependencies installed.

Usage: feed-server.py <directory> <port>
"""

import functools
import http.server
import socket
import sys
import threading


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def list_directory(self, _path):
        self.send_error(404)
        return None


class LoopbackV6Server(http.server.ThreadingHTTPServer):
    address_family = socket.AF_INET6


def main():
    directory, port = sys.argv[1], int(sys.argv[2])
    handler = functools.partial(QuietHandler, directory=directory)
    # `localhost` resolves to either loopback, so both answer.
    servers = [http.server.ThreadingHTTPServer(("127.0.0.1", port), handler)]
    try:
        servers.append(LoopbackV6Server(("::1", port), handler))
    except OSError:
        pass
    for server in servers[1:]:
        threading.Thread(target=server.serve_forever, daemon=True).start()
    servers[0].serve_forever()


if __name__ == "__main__":
    main()
