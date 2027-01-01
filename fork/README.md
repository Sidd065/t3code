# How this fork is kept

Agent Companion is T3 Code's newest stable release with our own changes on top. `main` is an unchanged copy of T3 Code. `agent-companion` is this fork, and every release is built from it.

Read [Publishing](#publishing) before you take over a release of T3 Code: nothing is published without a yes from the owner.

On a [T3OS host](t3os/README.md), Pi threads can use their own desktops alongside Claude and Codex.

## Rules that keep merges small

- Merge T3 Code's stable tags. Never rebase, never merge `main` or a nightly.
- Our code lives in folders called `fork`: `fork/`, `apps/*/src/fork/`, `packages/*/src/fork/`, `apps/mobile/modules/fork-*`. A file of T3 Code gets one line that calls it, or a few.
- Never delete a file of T3 Code: each later change to it would be a conflict. A screen we replaced stays in the code, without a way to it.
- Never touch `Migrations.ts`: T3 Code's versions refuse a database with a migration they do not know. Our data is in `userdata/fork.sqlite`. Its list of migrations in `ForkDatabase.ts` only grows, and an entry may only add things, because an older version has to go on with a newer file.
- Never touch translation files. Our texts are English and live in `fork` folders.
- Never add a value to an existing list or a new kind to an existing stream. An older app would refuse the whole answer. Add a call in `packages/contracts/src/fork`.
- The name, the pictures and the addresses of T3 Code stay in this repository. `fork/brand.mjs` changes them on the build copy. T3 Code's [trademarks](../TRADEMARK.md) must not be in anything we publish.
- This repository is public. No names of machines, addresses, accounts, people or projects, in code, tests or commit messages.

## Taking over a release of T3 Code

Wait two or three days after a stable release. T3 Code often follows up with a fix. A scheduled task in the app can start this by itself: once a day, with `fork/release-due.sh` as its command, so that a thread only starts when a release waits.

1. Look for a release: `git fetch upstream --tags`, then the newest tag like `v0.1.19`. Tags like `v0.1.19100` are ours.
2. Read its [release notes](https://github.com/pingdotgg/t3code/releases). Look for things we built too, for changes to accounts, usage limits, restarts, notifications, links for guests, the update of a server, and for new settings that wait for a person.
3. See which of T3 Code's files both sides changed:
   ```bash
   old=v0.1.18 new=v0.1.19
   comm -12 <(git diff --name-only $old HEAD | sort) <(git diff --name-only $old $new | sort)
   ```
   Read what T3 Code did in each of them, also when Git merges it without a conflict. Our line can end up in the wrong place.
4. `git merge $new`. For conflicts:
   - `pnpm-lock.yaml`: take T3 Code's, then run `pnpm install --no-frozen-lockfile`.
   - `apps/web/src/routeTree.gen.ts`: take T3 Code's. The next build of the web app writes it again.
   - `apps/server/src/policy/fixtures/current.json`: take T3 Code's and add our settings again. Its test names them.
   - Everything else: T3 Code's version, with our line put back where it belongs now. If T3 Code now does what we did, take theirs and delete ours.
5. `fork/check.sh`, about 4 minutes.
6. `fork/release.sh <version>`. It stops when T3 Code changed a place that `fork/brand.mjs` names, or when its name is left somewhere.
7. Try the finished server with a copy of a real database, in a home folder without sign-ins, so that no agent can start: `t3 serve --base-dir <copy>`. Open a few long threads.
8. Install the finished phone app on a phone, open it and connect it to that server. The build starts everything except this one, so only you can see that it opens.
9. Report: what is new in T3 Code, what changed for us, what the checks said, what you could not check. Then ask whether to publish, and wait.

## Versions

`0.1.18103` is the fourth release on top of T3 Code 0.1.18: T3 Code's last number, then three digits of our own that start with 100. The first release on T3 Code 0.2.0 is `0.2.100`. A number of ours can therefore never be one of T3 Code's, and every machine and app only moves to a higher one.

## Building

`fork/release.sh` explains what it needs. It builds everything on one Linux x64 machine, in about 7 minutes, and 10 the first time: the server for x64 and ARM64, the desktop app, the phone app. It starts each server and the desktop app once.

These files are not in the repository, by default in `~/.config/agent-companion`:

| File                                          | What it is                                                                                                                                  |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `android-release.p12`, `android-release.pass` | Signs the phone app. Without it, no phone can update; the app would have to be removed and installed again. Keep two copies on two machines |
| `google-services.json`                        | The phone app's entry in the Firebase project that sends the notifications                                                                  |
| `private-words.txt`                           | One word per line that must never appear in a commit or a finished program                                                                  |

Google will refuse apps of unregistered developers on Android phones worldwide during 2027, also outside its store. A free [limited distribution account](https://developer.android.com/developer-verification/guides/limited-distribution) covers up to 50 devices. The owner of the phones registers the app's name and the certificate of `android-release.p12` there. The key and the name stay the same.

## Publishing

Publishing cannot be undone: machines install a release by themselves. Only a person can agree to it. If a question about it goes unanswered, do not publish.

1. Push the branch.
2. Write `notes.md` into the results folder: what is new, in plain words, most important first.
3. `fork/publish.sh <results folder>`.
4. A day later, check that every machine has the new version. A server installs it once nothing has run on it for three minutes, commands in the background included. Its log names the threads it waits for (`fork.update-waits`). A machine that is always busy needs a person to choose a moment: `t3 update`. The desktop app and the phone app offer their update.

**When a release is bad:** publish a fixed one with a higher number. Do not delete the bad one, since machines may be fetching it. A server that cannot start with a new version goes back to the old one with the database from before, and does not try that version again. A phone cannot go back to a lower version without removing the app.

## Adding a machine

On a Linux machine, as the user who runs the agents:

1. Install the agents: Claude Code, Codex, Pi.
2. Install the server: `curl -fsSL https://github.com/Sidd065/t3code/releases/latest/download/install.sh | sh`
3. Give it an address. On a computer with this repository and a Cloudflare API token: `node fork/tunnel.mjs <name.example.org>`. Put the line it prints into `~/.t3/tunnel.token` on the new machine, readable only for its user. The machine then also has the address `share-<name.example.org>`, which shows shared threads and nothing else.
4. Write `~/.t3/service.env`:
   ```
   T3CODE_PORT=3773
   T3CODE_HOST=127.0.0.1
   ```
5. For notifications, put the key of the Firebase service account into `~/.config/agentc/firebase-service-account.json`. The server takes it over at the first message.
6. If you want to configure the accounts before importing conversations, create `~/.t3/hold-history` before the first start. Automatic imports stay paused until you remove that file and restart the service.
7. `t3 service install`, then `sudo $(command -v t3) browser setup` so that agents can use a browser.
8. `t3 pair` shows a link and a QR code for each device.

Then open Settings → Accounts on any device. Accounts that the new machine lacks have a button that adds them; it asks for the token again, because tokens never leave a machine.

Three of T3 Code's own settings start differently from what this fork is meant for. Search for them in the settings of the new machine:

- "Compact idle threads": Never. Otherwise a message to a Claude thread of over 200,000 tokens, written after an hour, first shortens the conversation to a summary.
- "Suggest next prompt": off. Each suggestion is a request.
- "Delete worktrees with deleted threads": on. A deleted thread keeps its worktree for the 30 days in which it can come back; this clears it away afterwards.

## Share links

T3 Code's own guest links are off. Ours use its page, its routes and its service, and each guest gets an instance of that service that reads through `guestWorld`. When T3 Code changes something there, these have to stay true:

- A guest reaches one thread, by a link that still holds, and nothing else on the machine. No link holds while its thread is deleted. The address for links lets through what the guest page loads and no other path.
- "Messages only" is a list of what may pass, so new things of T3 Code stay hidden by themselves. "Everything" is the thread as it is, without what is left out in `guestRecords`: what the owner wrote but did not send, other guests, and what the owner keeps beside the thread.
- What guests wrote never reaches an account that only its owner may use. A link can only skip the owner on OpenRouter and on own servers. That is asked again when the turn starts, because the thread can have another account by then, and a guest's failed turn does not move to such an account without a tap.
- Guests' messages wait on the thread in a share of T3 Code that no link leads to, so its apps show them.
- What guests write is cleaned of invisible signs, its pictures become links, and the agent reads who wrote it. Limits hold for the link and not only for the guest, because anybody can join again under another name.

## Deleted threads

T3 Code deletes a thread at once and for good. Here `ws.ts` hands what a person deletes to `ForkTrash`. It archives the thread, keeps it out of every list but its own, and lets T3 Code delete it after 30 days. For everything else such a deletion is an archive. When T3 Code changes something about archiving or deleting, these have to stay true:

- What runs in a thread ends before the thread goes to the archive, because the archive alone does not end it. If T3 Code refuses the archive, `ForkTrash` stops the thread and tries again.
- T3 Code's archive empties the queue and drops what guests wrote for the owner. In a deleted thread both stay, the queue on hold (`resting.ts` and its hooks in `Orchestrator.ts`). Scheduled tasks are switched off meanwhile, and `ForkTrash` remembers which.
- An app clears nothing it keeps for the thread, such as an unsent message with its pictures or open panels. T3 Code's clean-up after a deletion runs only where `canComeBack` says no.
- Whatever a thread waits for, it waits anew once it leaves the archive, and in the first ten minutes nothing starts by itself (`backAt` in `waitPlans`), so that the owner can look at it. A queue that was on hold is the owner's to resume.
- Only threads that stand in the list of `ForkTrash` are deleted for good by it, when their time is over or when somebody asks for that. Then the devices drop their unsent text and notes too (`ForkTexts`).
- T3 Code's own deletion still applies to a side chat that is deleted by itself, to threads that T3 Code removes, and to all threads of a removed project, also the deleted ones. The questions before those say that it is final.

## Files

`ForkFiles` creates, renames, deletes and restores what the file list shows, and `ForkUploads` takes files in. When T3 Code changes its file list or its editor, these have to stay true:

- Nothing is overwritten unasked. What a person deletes or replaces goes to the trash of the machine, laid out as freedesktop.org describes it, so a file manager shows it too. Only what stands in the list of `ForkFiles` goes from there for good, after 30 days or when somebody asks for that.
- Nothing changes outside of a project, in Git's folder or in the app's own data, and a folder with a project in it stays (`filePlaces`).
- An upload comes in pieces, because Cloudflare's tunnel takes at most 100 MB in one request. What has arrived stays when the connection breaks or an update restarts the server, and the file gets its name once it is complete.
- In the web app the tabs of a renamed or deleted file follow (`fileTabs`). Text that T3 Code's editor has not saved yet stops the change, because the editor would write the old file again.
- On the phone a sheet lies above the rest of the app, so our notices appear inside it as well (`FileNotices`).

## Messages to a machine that is away

In a browser and in the desktop app, Enter holds a message while its machine is away, and `heldMessages` sends it later. The phone has T3 Code's own outbox. When T3 Code changes its composer, these have to stay true:

- What stands in the field is what goes out. The message is held with digests of its text, attachments, model and workspace, and any difference ends the hold.
- It looks and ends like T3 Code's own held send (`preparingComposerImages.ts`), which waits for pictures.
- `sendHeldMessage` repeats what `useComposerSend` does between Enter and the server. Compare the two when that part changes.
- It keeps its command id in every try, so that a lost answer makes no second message.
- It leaves only after the machine told its unsent texts and its threads, because another device can have sent the same text or another message. A newer message of a person ends the hold, unless it can be one of this app that was still on its way.
- Until it is out, `textSync` leaves its field alone and keeps another device's text for later.
- Nothing counts as a refusal while the machine is not ready, whatever the error says.

## Terminals

As a service on Linux, the server starts every terminal in a small process of its own, `t3 __terminal-keeper`, in the systemd scope that T3 Code makes for a terminal. A server that stops leaves these processes alone, and the next one finds them by their sockets in `userdata/fork-terminals`. When T3 Code changes its terminal manager, these have to stay true:

- A keeper runs for as long as its shell, so it meets servers of other versions, older ones too. Its messages are only ever added to (`terminalKeeper.ts`), and it loads nothing after its start, because an update deletes the program it came from.
- Nothing is lost and nothing comes twice. The keeper holds what the shell wrote until the server says how far the stored text goes. The hooks in `Manager.ts` do that right after each write, and at the stop they finish the write that is still open.
- The manager's first listener on a terminal is the one that stores its output. Others only watch.
- A terminal that was left is opened again before the server answers anybody, with the same folder, environment and size. With any difference T3 Code would start a new shell.
- T3 Code's other processes with a terminal, such as sign-ins, end with the server.

`systemctl --user stop 't3code-terminal-*.scope'` ends the terminals of every T3 home of this user, whether a server runs or not.

## Long-running work

An agent often starts something that takes hours and ends its turn. T3 Code ends such work together with the agent, and the agent only hears of it with the next message. Here a detached job goes on, and for everything else the agent is told at once. When T3 Code changes how it ends agents, or what it writes down about lost work, these have to stay true:

- What an agent detached with `nohup`, `setsid` or `&` moves to a systemd scope of its own, so it outlives the agent, the thread and the server. `detachedJobs` looks every ten seconds, and right before anything ends the agent (`keepJobs`). A process belongs to the agent while its chain of parents leads there. Nothing moves once the agent has ended, because then its ordinary commands look the same. Force stop also ends detached jobs that still belong to the thread.
- Any other work in the background wakes its thread when it is lost with a restart, with a crash of the agent or with a new token for the account, whether the agent waits for it or not. Claude Code reports the end of each command, so its agent relies on hearing of it. Threads that are settled, snoozed, archived or stopped stay at rest. Three consecutive crashes can restart work automatically. After a fourth, check the job and send a message to continue.
- A move to a different provider leaves busy sessions running. An automatic update waits for commands on either provider. On restart the current agent hears what was lost, unless a fresh context separated the conversations.
- The turn that starts lost work again takes the place of the finished one before it only when somebody waits for that work (`restartContinuedRunIds`). Otherwise the parent of a delegated thread would get the same result twice.
- Claude Code brings scheduled jobs back by itself as soon as a turn runs, also on another account. The note has to say so, or the agent creates them a second time.
- `isRunningTask` says what an update waits for, and a change of account while its waiting time lasts: commands, monitors and helpers inside the agent. Timers, delegated threads, watched pull requests and detached jobs hold nothing up.

`systemctl --user list-units 't3code-job-*'` shows the detached jobs of every T3 home of this user.

## Stopping one background command

`ForkCommandStops` ends one command with the adapter's `stopTask`. When T3 Code changes its background work, these have to stay true:

- An agent that waits for the command (`awaited`) gets a message from the server, or the thread would stand still. The stop and this message belong together, so both run on when the app that asked goes away.
- No message is sent after a turn that failed or was stopped (`goesOnAfter`). The button follows the same rule (`commandStopsOf`): it only says "Stop and continue" when the thread will.
- Until the message is there, the agent waits for nothing. The parent of a delegated thread must not take that for its end, so the thread is marked for this moment (`toBeTold` in `ForkFollowUp`), and the parent looks again afterwards (`recoverDelegatedTask`).
- Claude Code starts no turn for a command that a person stopped, it tells the agent with the next message. So its adapter must not list the command until that turn comes (`userStoppedTaskIds`).
- A message and the start of a turn carry a copy of the list from a moment before. It must not bring a stopped command back (`keepStoredBackgroundTasks` in `EventSink`, `endedByUserTaskIds` in Claude's adapter). T3 Code solved a neighbouring case in #64956 and may solve these as well.
- Codex's `stopTask` is ours. It gives Codex two seconds to report the end itself, because that report brings the last output.
- The button only shows for the agents in `COMMAND_STOP_DRIVERS`. Others list their commands as well, but cannot stop a single one.
- T3 Code's thread list leaves background work out while a turn runs. The open conversation has it (`deriveThreadPendingBackgroundTasks`), and the phone reads it with our `useBackgroundTasks`.

## Where things are

| What                                | Server                     | Shared by web and phone                                           | Web                             | Phone                            |
| ----------------------------------- | -------------------------- | ----------------------------------------------------------------- | ------------------------------- | -------------------------------- |
| Our calls and settings              | `ForkWs`, `ForkSettings`   | `packages/contracts/src/fork`, `client-runtime/src/fork/settings` | `WaitSettings`                  | `WaitSettings`                   |
| Accounts, order, what is left       | `ForkAccounts`             | `accounts`, `accountViews`                                        | `AccountsPage`                  | `AccountsRouteScreen`            |
| Threads that stopped go on          | `ForkFollowUp`, `goOnPlan` |                                                                   | `useThreadNotices`              | `ThreadNotices`                  |
| Waiting times, unanswered questions | `ForkWaits`, `waitPlans`   | `answering`, `lateAnswer`                                         | `useThreadNotices`              | `ThreadNotices`                  |
| Unsent text and notes               | `ForkTexts`                | `textSync`, `notes`                                               | `ThreadNote`                    | `ThreadNoteBar`                  |
| Messages to a machine that is away  |                            | `heldMessages`                                                    | `sendHeldMessage`               |                                  |
| Conversations started elsewhere     | `ForkHistory`              |                                                                   |                                 |                                  |
| Notifications                       | `ForkPush`, `ForkFirebase` | `push`                                                            |                                 | `modules/fork-notifications`     |
| Updates                             | `ForkUpdates`              |                                                                   |                                 | `modules/fork-updates`           |
| Long-running work                   | `detachedJobs`             | `shared/src/fork/backgroundTasks`                                 |                                 |                                  |
| Terminals that keep running         | `KeptTerminals`            |                                                                   |                                 |                                  |
| Stopping one background command     | `ForkCommandStops`         | `commandStops`                                                    | `CommandStopButton`             | `CommandStopButton`              |
| Share links                         | `ForkShares`, `ForkGuests` | `shares`                                                          | `ShareDialog`                   | `ShareSheet`                     |
| Deleted threads and files           | `ForkTrash`, `ForkFiles`   | `trash`                                                           | `RecentlyDeletedPage`           | `RecentlyDeletedRouteScreen`     |
| Files and uploads                   | `ForkFiles`, `ForkUploads` | `fileActions`, `upload`                                           | `useFileChanges`, `FileDialogs` | `FileMenu`, `modules/fork-files` |
| Tunnel                              | `ForkTunnel`               | `machineUrls`                                                     |                                 |                                  |

Server files are in `apps/server/src/fork`. The desktop app has one file of ours, `apps/desktop/src/fork/ConnectionsWithoutKeyring.ts`: T3 Code itself cannot add a machine on a Linux desktop without a keyring. The stories in `apps/server/stories/*.fork.story.ts` show how the parts work together and are the best place to start reading.
