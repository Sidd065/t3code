<p align="center">
  <img src="../fork/brand/pictures/icon-192.png" width="80" height="80" alt="" />
</p>

<h1 align="center">Agent Companion</h1>

Agent Companion runs Claude Code, Codex, Pi and other coding agents on your own machines. You work with them from an Android phone, a Linux desktop or a browser.

> [!IMPORTANT]
> An unofficial fork based on the [T3 Code](https://github.com/pingdotgg/t3code) source code. Not affiliated with, endorsed by or maintained by T3 Tools, Inc. For the original, its store apps and its support, go there.

It follows T3 Code's stable releases, and is built for the daily work of one person with several accounts and several machines. Fixes for others are not promised.

## What it adds

- **Several accounts for one agent.** One page shows what is left of each account and when it resets. When an account is used up, a thread continues with the next one, in the same conversation. You can also move one, several or all threads yourself.
- **Work does not stop while you are away.** An agent asks something, an account runs out, a sign-in breaks: for each of these you set how long it waits for you, up to "never go on without me". After that time the work continues by itself.
- **Notifications you can answer.** On Android, also with the app closed.
- **The same draft on every device.** Begin a message on the desktop and finish it on the phone. Notes about a thread work the same way.
- **Messages to a machine that is away.** [Press Enter anyway](#write-to-a-machine-that-is-away). The message goes out by itself once the machine is back.
- **Every conversation of a machine.** What you started with Claude Code or Codex in a terminal is a thread as well.
- **Undo for deleted threads.** You can [restore a thread](#restore-a-deleted-thread) for 30 days.
- **Terminals that keep running.** What you start in a terminal [goes on](#keep-a-terminal-running) while the server restarts or updates.
- **Jobs that take hours.** What an agent starts with `nohup` [keeps running](#let-an-agent-work-for-hours), whatever happens to its session, its thread or the server. If a restart ends another command, the agent is told at once.
- **One command stopped, the rest untouched.** You can [end a single command](#stop-one-background-command) that an agent runs in the background.
- **Files from every device.** [Create, rename, delete and upload files](#change-files) in a thread's file list, also from the phone. What you delete can be restored for 30 days.
- **Links for others.** [Show a thread](#share-a-thread) to people without the app: only the messages or everything, read-only or with messages that wait for your yes. A link ends when you say, and you see who has it open.
- **An address of your own.** A machine is reachable through your own Cloudflare tunnel, without an account anywhere else.
- **Updates that wait.** A server installs a new release once no agent works on it and no agent has a command in the background. If the new version does not start, it goes back to the old one with the database from before.

T3 Connect, app.t3.codes and the store apps belong to T3 Code and are not part of this. The rest of [T3 Code's user guide](../docs/user/README.md) applies here too.

## Install

Everything is in the [latest release](https://github.com/Sidd065/t3code/releases/latest). There are no builds for macOS, Windows and iPhone.

**A machine that runs agents** (Linux, x64 or ARM64). It needs at least one agent that is installed and signed in.

```bash
curl -fsSL https://github.com/Sidd065/t3code/releases/latest/download/install.sh | sh
t3 service install   # runs now, and whenever the machine starts
t3 pair              # a link and a QR code for each device
```

**Desktop app** (Linux x64): the AppImage or the `.deb` package. It has a server of its own and can also connect to other machines. Their keys are kept in the keyring of your desktop, or in a file that only you can read if it has none.

**Phone app** (Android): the `.apk` file. It tells you about new versions and installs them. Notifications come through Firebase, and the released app only listens to its owner's project. For your own, [build the app](../fork/README.md#building) with your own `google-services.json`.

### Reach a machine from anywhere

Create a tunnel in Cloudflare's dashboard whose public address leads to `http://127.0.0.1:3773`. Save its token on the machine as `~/.t3/tunnel.token` and run `t3 service restart`. From then on `t3 pair` shows links with this address. [`fork/tunnel.mjs`](../fork/tunnel.mjs) does the part at Cloudflare for you, and adds a second address for share links, where nothing else of the machine can be reached.

Whoever has a pairing link can use the machine like you. A link works once, for five minutes. Do not put Cloudflare Access in front, the apps cannot sign in there.

### Add accounts

Open **Settings → Accounts**. For Claude, enter a name and a token from `claude setup-token`. For Codex, sign in with ChatGPT. The account is added on every connected machine, and the order of the list decides which one is used first.

The terms of Anthropic and OpenAI forbid getting around usage limits. Neither says whether several accounts of one person count as that. The decision is yours: set the waiting time for a used-up account to "never", and no thread changes its account by itself.

### Share a thread

This needs a machine with an address, see above. Open the thread's menu, choose **Share with guest…**, and pick what the link shows and allows. Whoever has the link can open it.

- **Messages only** shows what you and the agent wrote, plans, questions with their answers, and the names of files you attached. **Everything** also shows the agent's thoughts, commands and their output.
- Guests' messages wait in the thread until you send or dismiss them. A link can also pass them **straight to the agent**, as long as the thread runs on OpenRouter or on a server of your own. On any other account they wait for you again, because Anthropic and OpenAI do not allow sharing one.
- An agent does what a message says, with the rights that the thread has. Send on only what you would write yourself, and give a link without your yes only to people you trust with the machine.
- A link ends at the time you chose, or when you revoke it. While the thread is archived, guests can only read. When you delete the thread its links stop working, and they work again if you restore it.

T3 Code's page about guest links does not apply here.

### Write to a machine that is away

Press Enter as usual. In a browser and in the desktop app the text stays in its field, a clock marks the thread in the list, and the message goes out by itself once the app reaches the machine again, also after a restart of the app. This works for new threads too, and with pictures and files. The phone app puts such a message into the thread at once and marks it until it is sent.

- To take the message back, press **Esc** or choose **Cancel**. A change of the text, the model or the permissions takes it back as well, and Enter makes it wait again.
- If the thread got another message meanwhile, from your phone for example, or if yours waited for more than a day, it stays in its field and a notice asks you to read it again. The same happens when the machine refuses it.
- Text that you left unsent in the same thread on another device stays there. It appears in this field once the waiting message is out.
- Answers to questions, approvals, side chats and messages to several models at once need a connection.

### Keep a terminal running

If the server is a background service on Linux (`t3 service install`), a terminal and the programs in it go on while the server restarts, updates or crashes. Afterwards you see what they wrote in the meantime.

- An update does not wait for a program in a terminal, only until nobody has typed there for three minutes.
- After a restart of the machine you find the old text and a new shell.
- A terminal ends when you close it, and with its thread as before. Removing the service ends all of them.

### Let an agent work for hours

On a Linux machine with systemd:

- **A job that the agent detached**, with `nohup`, `setsid` or `&`, keeps running after the agent's session ends, after you delete the thread, and while the server restarts, updates or crashes. Codex is stricter: it ends all jobs but those with `setsid` once its command is over. The app does not list a detached job. On the machine, `systemctl --user list-units 't3code-job-*'` shows these jobs, and `systemctl --user stop <name>` ends one.
- **The commands that a thread lists** end together with the agent. If a restart or a crash ends them, the agent is told at once and can start them again. Claude Code brings its scheduled jobs back by itself.
- **An update waits** until no agent works and no listed command runs. For a command that never ends, such as a dev server, choose the moment yourself: run `t3 update` on the machine, or use **Settings → Environments** in an app that already has the new version.

### Stop one background command

Agents run commands in the background, such as a dev server or a long test. A thread lists them with the time they have been running, also while the agent works. In the browser and in the desktop app, choose **Details** next to the line about them. On the phone, tap the branch icon at the top, then **Background work**, then the line above the message field.

- **Stop** ends this one command. The agent learns of it with the next message.
- **Stop and continue** is there for a command that the agent waits for. The agent continues at once, without the result.
- With Codex, a command is listed once the turn that started it is over.
- Claude Code, Codex, Cursor, GitHub Copilot and OpenCode can do this. With other agents you can only stop everything at once.

### Restore a deleted thread

Choose **Undo** right after you deleted it, or open **Settings → Recently deleted** within 30 days. The thread comes back with its messages and side chats, your notes, the message you had not sent yet, scheduled tasks, share links and what guests wrote to you. Queued messages wait until you resume the queue.

Deleting a thread stops its agent, closes the agent's open questions, ends the thread's terminals and stops watching its pull requests. Restoring it does not start those again. A thread that was only waiting, for example for its account, gives you at least ten minutes before it continues, and **Wait for me** keeps it where it is.

Its worktree stays too, with everything in it that was not committed. If you want worktrees to go once their threads are deleted for good, turn on **Settings → Worktrees → Delete worktrees with deleted threads** in a browser or the desktop app. Worktrees with changes that are not committed are kept.

A side chat that you delete by itself is gone at once. So are all threads of a project that you remove, also those in Recently deleted.

### Change files

Open the file list of a thread. Its **+** button creates and uploads. A right-click on a file or folder, or a long press on the phone, opens a menu with **Rename…** and **Delete**. In a browser and in the desktop app you can also drop files and folders on the list. The phone app saves files to its Downloads folder and shares them with other apps.

- If the connection breaks, an upload continues by itself. If a name is taken, you choose: skip the file, keep both, or replace the old one.
- What you delete or replace goes to the trash of that machine. Choose **Undo** right after it, or open **Settings → Recently deleted** within 30 days. Where a disk has no trash, the app asks before it deletes for good.
- The phone uploads only while its app is running.

## Privacy

This version sends no usage data, no crash reports and no diagnostics to anybody. What you write goes to the agent you picked, and through it to its provider. The agents are programs of their own and contact their makers as they do in a terminal. Your devices talk to your machines directly, or through your tunnel. Cloudflare can see what passes through a tunnel, as with any website behind it.

Besides that, the programs contact:

| Address                                                                                                | What for                                                                                        |
| ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| `github.com`, `api.github.com`                                                                         | New versions of this app. `cloudflared` for your tunnel, if the machine has none or an old one  |
| `raw.githubusercontent.com`                                                                            | The names of new models, and the price list for the usage page                                  |
| `api.anthropic.com`, `chatgpt.com`                                                                     | What is left of your accounts                                                                   |
| `registry.npmjs.org`, `releases.openai.com`, `downloads.claude.ai` and those of other installed agents | New versions of the agents. Can be turned off in Settings                                       |
| `fcm.googleapis.com`, `oauth2.googleapis.com`                                                          | Notifications, if you set them up. Their text is encrypted for the phone, Google cannot read it |
| `t2.gstatic.com`, `github.githubassets.com` and the linked site                                        | Small icons beside links. Google learns the name of the site, not the page                      |
| `1.1.1.1`                                                                                              | Whether the name of your tunnel is public yet, if you have one                                  |
| `redirector.gvt1.com`                                                                                  | The dictionary for spelling in the desktop app, once                                            |
| `storage.googleapis.com`                                                                               | The browser for agents, once, when you install it                                               |

Some features of T3 Code contact other services once you turn them on, for example speech and issue trackers.

## Build and maintain

[fork/README.md](../fork/README.md) explains how the fork is kept, how to build it and how to add a machine.

## Credits

- [T3 Code](https://github.com/pingdotgg/t3code) by T3 Tools, Inc., which nearly all of this is. MIT licence.
- [ryankhart/t3code](https://github.com/ryankhart/t3code) (Apache 2.0 and MIT) and [Yarden-zamir/t3code](https://github.com/Yarden-zamir/t3code) (MIT) showed how a fork can send its own notifications, update its phone app from GitHub and continue on the next account.
- [d3labs-dev/t3code](https://github.com/d3labs-dev/t3code), [elliptic1/t3code](https://github.com/elliptic1/t3code), [MikaMcFlurry/t3code](https://github.com/MikaMcFlurry/t3code) and T3 Code's pull request #24128 gave ideas.

The source code is under the [MIT licence](../LICENSE). The names and logos of T3 Code are not, see [TRADEMARK.md](../TRADEMARK.md).
