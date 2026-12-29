"""Runs one Python file with every httpx request sent to the test's world (relayWorld), and counts signatures.

Usage: python _relay_httpx.py <file>. WORLD_RELAY is the address of the world, SIGNATURES the file that gets one line
per signature. Any other connection stops the process.
"""

import os
import runpy
import socket
import sys

import httpx
from eth_account.signers.local import LocalAccount

RELAY = httpx.URL(os.environ["WORLD_RELAY"])
send = httpx.AsyncHTTPTransport.handle_async_request


async def to_the_world(self, request):
    headers = [(k, v) for k, v in request.headers.raw if k.lower() != b"host"]
    headers += [(b"host", RELAY.netloc), (b"x-relay-url", str(request.url).encode())]
    content = await request.aread()
    return await send(self, httpx.Request(request.method, RELAY, headers=headers, content=content, extensions=request.extensions))


httpx.AsyncHTTPTransport.handle_async_request = to_the_world


def counted(name):
    real = getattr(LocalAccount, name)

    def sign(self, *args, **kwargs):
        with open(os.environ["SIGNATURES"], "a") as f:
            f.write(name + "\n")
        return real(self, *args, **kwargs)

    return sign


for name in [n for n in dir(LocalAccount) if "sign" in n.lower() and not n.startswith("_") and callable(getattr(LocalAccount, n))]:
    setattr(LocalAccount, name, counted(name))

connect = socket.socket.connect


def only_the_world(self, address):
    if self.family in (socket.AF_INET, socket.AF_INET6) and (address[0], address[1]) != (RELAY.host, RELAY.port):
        raise RuntimeError(f"blocked: {address}")
    return connect(self, address)


socket.socket.connect = only_the_world
sys.argv = sys.argv[1:]
runpy.run_path(sys.argv[0], run_name="__main__")
