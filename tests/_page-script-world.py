# Runs a script that a page prints, unchanged, against a server on this machine. Each host name goes to that server,
# over plain sockets, so the script's own urllib opener handles real status lines, redirects and slow bodies.
# stdin: the script. argv: its arguments. WORLD: the answers as JSON, or WORLD_FILE: a file with them
# (Linux takes at most 128 KiB in one environment variable). A line "HIT {...}" on stderr is one request received.
import http.client, http.server, json, os, socket, sys, threading, time

if "WORLD_FILE" in os.environ:
    with open(os.environ["WORLD_FILE"], encoding="utf-8") as f:
        W = json.load(f)
else:
    W = json.loads(os.environ["WORLD"])
STDERR = sys.stderr


def rpc(q):
    kind, p = W.get("rpc"), q["params"]
    if kind == "error":
        return {"error": {"code": -32011}}
    if kind == "null":
        return {"result": None}
    if q["method"] == "eth_blockNumber":
        return {"result": hex(1000010)}
    if q["method"] == "eth_getBlockByNumber":
        return {"result": {"timestamp": hex(int(p[0], 16) // 5)}}
    topics = p[0]["topics"]
    logs = W.get("logs", {}).get("0x" + topics[2][-40:], [])
    return {"result": [{"topics": [topics[0], l["sender"], topics[2]], "data": hex(l["units"])} for l in logs]}


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def answer(self):
        host = self.headers["Host"]
        sent = self.rfile.read(int(self.headers.get("Content-Length") or 0)).decode()
        print("HIT " + json.dumps({"host": host, "path": self.path, "method": self.command, "headers": dict(self.headers), "body": sent}), file=STDERR, flush=True)
        a = W["hosts"].get(host, {"status": 200, "body": "another place"})
        if host == "base-rpc.publicnode.com" and not a:
            a = {"status": 200, "body": json.dumps(rpc(json.loads(sent)))}
        if "raw" in a:
            self.wfile.write(a["raw"].encode())
            return
        self.send_response(a["status"])
        for name, value in a.get("headers", []):
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(a.get("body", "").encode())
        while a.get("drip"):  # one byte at a time, so the socket timeout does not fire
            self.wfile.write(b" ")
            self.wfile.flush()
            time.sleep(0.05)

    do_GET = do_POST = answer


server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
server.daemon_threads = True
server.handle_error = lambda *args: None
threading.Thread(target=server.serve_forever, daemon=True).start()


class Local(http.client.HTTPConnection):
    def __init__(self, host, timeout=None, **ignored):
        super().__init__(host, timeout=timeout)

    def connect(self):
        self.sock = socket.create_connection(server.server_address, self.timeout)


http.client.HTTPConnection = http.client.HTTPSConnection = Local
exec(compile(sys.stdin.read(), "page_script", "exec"), {"__name__": "__main__"})
