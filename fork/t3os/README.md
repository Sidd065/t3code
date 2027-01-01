# Agent Companion on T3OS

Finish [T3OS desktop setup](https://github.com/pingdotgg/t3os) on the server first. Claude Code and Codex use the desktop MCP server and managed settings installed by T3OS. Keep the Agent Companion server running headless so that its children start without the shared viewer's display.

For an existing **Pi** provider, run these commands as the server user, from the fork checkout on that host. Tested with T3OS 0.0.9 and Pi 1.12.0.

```sh
python3 fork/t3os/smoke.py
python3 fork/t3os/enable.py
```

The smoke test uses Pi with a temporary local model and checks that two concurrent threads get different displays, their Bash tools can reach those displays, and restricted threads have no desktop tools. It starts two temporary T3OS desktops. T3OS reclaims them after its normal disconnect timeout.

The installer copies the extension to `~/.local/share/agent-companion/t3os` and adds it to the Pi provider's launch arguments. Use `--provider <instance-id>` for a custom Pi instance. Run the installer again to update it. Run it with `--disable` to detach it. Other providers and standalone Pi keep their own settings.

Start a new full-access Pi thread. Ask it to call `mcp__t3os__screen_info`, then run `xdpyinfo` in Bash. Both should report the same display. Use the private VNC address returned by the tool to watch. Use the shared viewer on port 5999 to switch between sessions. Keep VNC on your private network or use an SSH tunnel. Separate screens prevent pointer and keyboard interference. Threads still run as the same Unix user and share files.

## Starting at boot

The desktop service can take 30 seconds to start while T3OS waits for a GPU. On a systemd user installation, order the local server after the desktop daemon so the first restored thread can use its screen. These commands take effect on the next service start and leave active work alone.

```sh
install -Dm644 fork/t3os/desktop.conf ~/.config/systemd/user/t3code.service.d/desktop.conf
systemctl --user daemon-reload
```

If the desktop fails, Agent Companion still starts for headless work. To undo the ordering, remove only that drop-in and reload the user manager.
