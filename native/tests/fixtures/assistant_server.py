"""Offline llama-server fixture for the resident WebKit smoke test."""
import json
from http.server import BaseHTTPRequestHandler
from pathlib import Path
import socketserver
import sys
import time


class Handler(BaseHTTPRequestHandler):
    def address_string(self):
        return "fixture"

    def do_GET(self):
        assert self.path == "/health"
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b'{"status":"ok"}')

    def do_POST(self):
        assert self.path == "/v1/chat/completions"
        size = int(self.headers["Content-Length"])
        assert size < 1024 * 1024
        body = json.loads(self.rfile.read(size))
        messages = body["messages"]
        prompt = messages[-1]["content"]
        tools = {item["function"]["name"] for item in body.get("tools", [])}
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()

        def send(delta):
            payload = json.dumps({"choices": [{"delta": delta}]}, ensure_ascii=False)
            self.wfile.write(("data: " + payload + "\n\n").encode())
            self.wfile.flush()

        send({"reasoning_content": "HIDDEN_REASONING_FIXTURE"})
        if messages[-1]["role"] == "tool":
            send({"content": "Finished **the task**."})
        elif prompt.startswith("Inspect context"):
            # Echo only deterministic evidence from the *actual inference
            # payload*. The view cannot satisfy this test by changing labels.
            info = json.loads(messages[0]["content"].rsplit("\n", 1)[-1])
            folder = Path(info["current_directory"]).name
            names = info["visible_entries_sample"]
            evidence = [folder, "tools" if tools else "chat", *names]
            if "SHELL_7208" in info.get("last_completed_terminal_command", ""):
                evidence.append("shell received")
            if "Cuttlefish" in info.get("project_notes", ""):
                evidence.append("memory received")
            if "Tether Explorer" in info.get("readme_excerpt", ""):
                evidence.append("README received")
            send({"content": " | ".join(evidence)})
        elif prompt == "Format reply":
            send({"content": """## Session report

The **build** passed for `src/main.py`.

1. Check the inputs
   - Read the *current* directory
   - Keep the terminal open
2. Run the tests

- [x] Reviewed
- [ ] Publish

| File | Status | Tests |
| :--- | :---: | ---: |
| `main.py` | Ready | 12 |
| `util.py` | Ready | 7 |

~~~py
def greet(name):
    print("Hi", name)
~~~

> Treat the next line as text.

<img src=x onerror="window.INJECTED=true">

[Details](javascript:void(0))"""})
        elif tools:
            assert "file_write" in tools and "agent" not in tools
            if prompt == "Ask me":
                tool, args = "ask_user", {"questions": [{"question": "Which color?", "options": ["Green", "Blue"]}]}
            elif prompt == "Check status":
                tool, args = "bash", {"command": "test -f allow.py"}
            elif prompt == "Inspect files":
                tool, args = "bash", {"command": "ls -la src"}
            elif prompt == "Create folder":
                tool, args = "bash", {"command": "mkdir -p reports"}
            elif prompt == "Edit code":
                tool, args = "file_edit", {"file_path": "allow.py", "old_string": "Hello", "new_string": "Hi"}
            elif prompt == "Delete code":
                tool, args = "bash", {"command": "rm allow.py"}
            elif prompt == "Redirect":
                tool, args = "bash", {"command": "pwd > local.txt"}
            else:
                tool = "file_write"
                name = "allow.py" if prompt == "Write code" else "never.py"
                args = {"file_path": name, "content": 'print("Hello, Tether!")\n'}
            send({"tool_calls": [{"index": 0, "id": "test" + str(len(messages)), "type": "function",
                                  "function": {"name": tool, "arguments": json.dumps(args)}}]})
        elif prompt == "Stop me":
            for _ in range(60):
                send({"content": "word "})
                time.sleep(.08)
        else:
            send({"content": "Hello, 🦑. <img src=x onerror=alert(1)> "})
            send({"content": "\n\x60\x60\x60py\nprint('Hi')\n\x60\x60\x60"})
        self.wfile.write(b"data: [DONE]\n\n")


class Server(socketserver.UnixStreamServer):
    def handle_error(self, request, client_address):
        # A Stop early in a stream intentionally disconnects the client.
        if not isinstance(sys.exc_info()[1], (BrokenPipeError, ConnectionResetError)):
            super().handle_error(request, client_address)


path = sys.argv[sys.argv.index("--host") + 1]
assert Path(path).suffix == ".sock"
with Server(path, Handler) as server:
    server.timeout = 30
    for _ in range(32):
        server.handle_request()
