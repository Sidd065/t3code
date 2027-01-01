"""Install the T3OS Pi extension for one existing local Agent Companion provider."""

import argparse
import json
import os
from pathlib import Path
import shlex
import shutil
import subprocess
import tempfile


def rpc(method, **data):
    result = subprocess.run(
        ["t3", "rpc", method, "-"], input=json.dumps(data), capture_output=True, text=True
    )
    if result.returncode:
        # An RPC error can include the settings. Do not repeat it in the terminal.
        raise SystemExit(f"{method} failed. Check that the local Agent Companion server is running.")
    return json.loads(result.stdout or "null")


def configure(args):
    directory = Path.home() / ".local/share/agent-companion/t3os"
    extension = str(directory / "pi.mjs")
    instances = rpc("server.getSettings").get("providerInstances", {})
    provider = instances.get(args.provider)
    if not provider or provider.get("driver") != "pi":
        raise SystemExit("Select a configured Pi provider with --provider <instance ID>.")
    config = provider.setdefault("config", {})
    original = config.get("launchArgs", "")
    option = "--extension " + shlex.quote(extension)
    if args.disable:
        # Leave unrelated quoting and whitespace intact.
        new = (" " + original + " ").replace(" " + option + " ", " ").strip()
    else:
        for path in ("/etc/t3os/AGENTS.md", "/usr/local/lib/t3os/agent-shell.sh",
                     "/usr/local/lib/t3os/desktop_mcp.py"):
            if not Path(path).is_file():
                raise SystemExit(f"Finish T3OS desktop setup first. Missing {path}")
        os.umask(0o077)
        directory.mkdir(parents=True, exist_ok=True)
        name = "pi.mjs"
        with tempfile.TemporaryDirectory(dir=directory) as tmp:
            file = Path(tmp) / name
            shutil.copyfile(Path(__file__).with_name(name), file)
            file.replace(directory / name)
        new = original if extension in shlex.split(original) else (original + " " + option).strip()
    if new != original:
        config["launchArgs"] = new
        # Keep redacted environment entries so the server preserves stored credentials.
        rpc("server.updateSettings", patch={"providerInstances": instances})
    print(f"Updated {args.provider}. Start a new thread to use the settings.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--provider", default="pi")
    parser.add_argument("--disable", action="store_true")
    configure(parser.parse_args())
