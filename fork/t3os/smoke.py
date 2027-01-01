"""Exercise Pi, the desktop MCP server and X11 on T3OS without sending prompts to a provider."""

from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import threading
import time
import uuid


class LocalModel(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        tools = {entry["function"]["name"] for entry in request.get("tools", [])}
        self.server.desktop = "mcp__t3os__screen_info" in tools
        results = [str(m["content"]) for m in request["messages"] if m["role"] == "tool"]
        self.server.results = results
        calls = [
            ("mcp__t3os__screen_info", {}),
            ("bash", {"command": 'xdpyinfo >/dev/null && test -z "$CLAUDE_CODE_SESSION_ID" && echo "shell=$DISPLAY"'}),
        ]
        delta = {"role": "assistant"}
        if self.server.desktop and len(results) < len(calls):
            name, args = calls[len(results)]
            delta["tool_calls"] = [{
                "index": 0, "type": "function", "id": f"call_{len(results)}",
                "function": {"name": name, "arguments": json.dumps(args)},
            }]
        else:
            delta["content"] = "Done"

        def chunk(payload, finish=None):
            reply = {
                "id": "chatcmpl-test", "object": "chat.completion.chunk",
                "created": int(time.time()), "model": "test",
                "choices": [{"index": 0, "delta": payload, "finish_reason": finish}],
            }
            return f"data: {json.dumps(reply)}\n\n"

        reason = "tool_calls" if "tool_calls" in delta else "stop"
        body = (chunk(delta) + chunk({}, reason) + "data: [DONE]\n\n").encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def exercise(mode):
    with tempfile.TemporaryDirectory() as tmp, ThreadingHTTPServer(("127.0.0.1", 0), LocalModel) as server:
        server.desktop = None
        server.results = []
        provider = {
            "api": "openai-completions", "apiKey": "local",
            "baseUrl": f"http://127.0.0.1:{server.server_port}/v1", "models": [{"id": "test"}],
        }
        Path(tmp, "models.json").write_text(json.dumps({"providers": {"localtest": provider}}))
        env = {
            "PATH": os.environ["PATH"], "HOME": str(Path.home()), "PI_CODING_AGENT_DIR": tmp,
            "T3CODE_THREAD_ID": str(uuid.uuid4()), "T3_PI_RUNTIME_MODE": mode,
        }
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            subprocess.run([
                "pi", "--mode", "json", "--no-session", "--offline",
                "--extension", str(Path(__file__).with_name("pi.mjs").resolve()),
                "--provider", "localtest", "--model", "test", "-p", "Check the screen",
            ], env=env, cwd=tmp, stdout=subprocess.DEVNULL, check=True, timeout=90)
        finally:
            server.shutdown()
        if mode != "full-access":
            assert server.desktop is False, "Unexpected desktop tools in a restricted thread"
            return
        assert server.desktop and len(server.results) == 2, "Pi did not run both desktop and shell tools"
        display = re.search(r"DISPLAY=(:1\d\d)", server.results[0])
        assert display and f"shell={display[1]}" in server.results[1], "Shell missed its desktop"
        return display[1]


if __name__ == "__main__":
    exercise("approval-required")
    with ThreadPoolExecutor(2) as pool:
        first, second = pool.map(exercise, ["full-access", "full-access"])
    assert first != second, "Two Pi threads shared a display"
    print(f"Restricted thread stayed headless. Separate X11 shells passed on {first} and {second}.")
