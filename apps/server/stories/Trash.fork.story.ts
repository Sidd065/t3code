import { assert, describe, it } from "@effect/vitest";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";

import {
  goesOn,
  guestWrites,
  HOUR_MS,
  makeForkStory,
  opens,
  resumesOn,
  selectionOf,
  usedUp,
  works,
} from "../testkit/ForkKit.ts";
import { Provider, type Steps, Story, Thread } from "../testkit/story/Story.ts";

const isArchived = (threadId: ThreadId, expected: boolean): Steps =>
  Story.projection(threadId, ({ thread }) => {
    assert.equal(thread.archivedAt !== null, expected);
    assert.isNull(thread.deletedAt);
  });
const OVERLOADED = { message: "Overloaded", code: "api_error_529" };
const isGone = (threadId: ThreadId): Steps =>
  Story.projection(threadId, ({ thread }) => assert.isNotNull(thread.deletedAt));
const rests = (threadId: ThreadId) => [
  ...Story.runningTurn(threadId, "short work"),
  Story.emit(Provider.turnCompleted(threadId)),
];
/** The first message in a fork of another thread. */
const asks = (threadId: ThreadId): Steps => [
  Story.when(Thread.send(threadId, "quick question")),
  Story.call(Provider.forkThread, { threadId }),
  Story.succeed(Provider.forkThread),
  ...Story.turnStarts(threadId, /quick question/),
];

describe("Fork: deleted threads can come back", () => {
  it.effect("ends what runs in the thread, and brings it back with all it had", () => {
    const kit = makeForkStory("trash-journey");
    const { story, pass, restart, writes, reads, scheduled, active } = kit;
    const { deletes, hearsOf, recentlyDeleted, restores } = kit;
    const { first } = story.providers;
    const queue = ["queued:held", "queued:held", "queued:held"] as const;
    const notice = { source: { kind: "system" }, outcome: "completed", summary: "Done" } as const;
    const t = Thread.ref("journey");
    const helper = Thread.ref("journey-helper");
    const other = Thread.ref("journey-other");
    return story(
      works(t),
      Story.when(Thread.delegate(t, "look it up", { as: helper })),
      Story.turnStarts(helper, /look it up/),
      Story.when(
        Thread.queue(t, "then the tests"),
        Thread.queue(t, "words of an agent", { createdBy: "agent", creationSource: "mcp" }),
        Thread.queue(t, "and the docs"),
        Thread.queue(t, "the build is done", {
          createdBy: "agent",
          creationSource: "server",
          notification: notice,
        }),
      ),
      writes(t, "unsent", "half a thou"),
      writes(t, "note", "see the ticket"),
      scheduled(t, "nightly"),
      scheduled(t, "paused", { enabled: false }),
      scheduled(other, "nightly elsewhere"),

      deletes(t),
      Story.turnInterrupts(t),
      Story.turnInterrupts(helper),
      hearsOf(t, "no answer"),
      pass("1 second"),
      hearsOf(t, "kept"),
      isArchived(t, true),
      recentlyDeleted(t),
      active("nightly elsewhere"),

      restart(pass("29 days")),
      restores(t),
      isArchived(t, false),
      recentlyDeleted(),
      active("nightly", "nightly elsewhere"),
      reads(t, "note", "see the ticket"),
      reads(t, "unsent", "half a thou"),
      restart(pass("2 days")),
      isArchived(t, false),
      // The owner stopped it, so nothing goes on by itself.
      Story.runs(t, ["interrupted", ...queue, "cancelled:held"]),
      Story.when(Thread.resumeQueue(t)),
      opens(t, first),
      Story.turnStarts(t, /then the tests/, { provider: first }),
    );
  });

  it.effect("takes its side chats along, and no other thread of the family", () => {
    const { story, pass, deletes, restores } = makeForkStory("trash-family");
    const t = Thread.ref("family");
    const side = Thread.ref("family-side");
    const fork = Thread.ref("family-fork");
    const sideOfFork = Thread.ref("family-fork-side");
    return story(
      rests(t),
      Story.when(Thread.fork(t, side, { sideChat: true }), Thread.fork(t, fork)),
      asks(fork),
      Story.when(Thread.fork(fork, sideOfFork, { sideChat: true })),
      Story.when(Thread.send(sideOfFork, "quick question")),
      Story.turnStarts(sideOfFork, /quick question/),
      asks(side),
      Story.when(Thread.queue(side, "one more thing")),
      deletes(t),
      Story.turnInterrupts(side),
      pass("1 second"),
      isArchived(t, true),
      isArchived(side, true),
      isArchived(fork, false),
      isArchived(sideOfFork, false),
      Story.runs(fork, ["running"]),
      Story.runs(sideOfFork, ["running"]),
      restores(t),
      isArchived(t, false),
      isArchived(side, false),
      Story.runs(side, ["interrupted", "queued:held"]),
    );
  });

  it.effect("stops helpers that work or wait, also when their turn was taken back", () => {
    const kit = makeForkStory("trash-helpers");
    const { story, pass, settings, deletes, recentlyDeleted, restores } = kit;
    const { first } = story.providers;
    const [one, two, three] = [Thread.ref("one"), Thread.ref("two"), Thread.ref("three")];
    const [four, side] = [Thread.ref("four"), Thread.ref("four-side")];
    const [waits, works, waitsToo] = [Thread.ref("a"), Thread.ref("b"), Thread.ref("c")];
    const ofSide = Thread.ref("d");
    const delegates = (threadId: ThreadId, helper: ThreadId): Steps => [
      Story.when(Thread.send(threadId, "ask somebody")),
      ...Story.turnStarts(threadId, /ask somebody/),
      Story.when(Thread.delegate(threadId, "look it up", { as: helper })),
      ...Story.turnStarts(helper, /look it up/),
      Story.emit(Provider.turnCompleted(threadId)),
    ];
    const rewinds = (threadId: ThreadId): Steps => [
      Story.when(Thread.rollback(threadId, 1, { restoreFiles: false })),
      Story.call(first.rollbackThread, { threadId }),
      Story.succeed(first.rollbackThread),
      // The thread does not say any more that a helper is at work.
      Story.shell(threadId, (shell) => assert.isUndefined(shell.runningSubagentCount)),
    ];
    return story(
      settings({ waits: { accountUsedUp: null } }),
      rests(one),
      delegates(one, waits),
      usedUp(waits, HOUR_MS / 2),
      rests(two),
      delegates(two, works),
      rewinds(two),
      rests(three),
      delegates(three, waitsToo),
      usedUp(waitsToo, HOUR_MS / 2),
      rewinds(three),
      rests(four),
      Story.when(Thread.fork(four, side, { sideChat: true })),
      asks(side),
      Story.emit(Provider.turnCompleted(side)),
      delegates(side, ofSide),
      usedUp(ofSide, HOUR_MS / 2),
      rewinds(side),
      pass("1 second"),

      deletes(one),
      Story.call(first.interruptTurn, { threadId: one }),
      Story.succeed(first.interruptTurn),
      deletes(two),
      Story.turnInterrupts(works),
      deletes(three),
      deletes(four),
      pass("5 seconds"),
      recentlyDeleted(one, two, three, four),
      isArchived(one, true),
      isArchived(two, true),
      isArchived(three, true),
      isArchived(side, true),
      pass("1 day"),
      Story.runs(waits, ["failed"]),
      Story.runs(works, ["interrupted"]),
      Story.runs(waitsToo, ["failed"]),
      Story.runs(ofSide, ["failed"]),
      restores(four),
      isArchived(side, false),
    );
  });

  it.effect("ends an agent that does not react, also when the server restarts meanwhile", () => {
    const kit = makeForkStory("trash-stuck");
    const { story, pass, restart, deletes, hearsOf, recentlyDeleted } = kit;
    const { first } = story.providers;
    const t = Thread.ref("stuck");
    return story(
      works(t),
      deletes(t),
      Story.call(first.interruptTurn, { threadId: t }),
      Story.when(Thread.queue(t, "from another device")),
      pass("10 seconds"),
      hearsOf(t, "kept"),
      recentlyDeleted(t),
      isArchived(t, false),
      restart(),
      pass("1 minute"),
      isArchived(t, true),
      recentlyDeleted(t),
      Story.runs(t, ["interrupted", "queued:held"]),
    );
  });

  it.effect("deletes it for good after 30 days, or when the owner says so", () => {
    const kit = makeForkStory("trash-end");
    const { story, pass, restart, deletes, recentlyDeleted, deletesForGood } = kit;
    const late = Thread.ref("late");
    const early = Thread.ref("early");
    const kept = Thread.ref("kept");
    return story(
      rests(late),
      rests(early),
      rests(kept),
      deletes(late),
      restart(pass("29 days")),
      deletes(early),
      pass("1 second"),
      recentlyDeleted(late, early),
      isArchived(late, true),
      pass("1 day"),
      isGone(late),
      recentlyDeleted(early),
      // A thread that is not in the list stays, whoever asks.
      deletesForGood(early, kept),
      isGone(early),
      isArchived(kept, false),
      recentlyDeleted(),
    );
  });

  it.effect("follows what others do with the thread", () => {
    const kit = makeForkStory("trash-others");
    const { story, pass, restart, writes, reads } = kit;
    const { deletes, hearsOf, recentlyDeleted, restores, cannotRestore } = kit;
    const back = Thread.ref("back");
    const gone = Thread.ref("gone");
    const old = Thread.ref("old");
    const side = Thread.ref("side");
    return story(
      rests(back),
      rests(gone),
      rests(old),
      Story.when(Thread.archive(old), Thread.fork(gone, side, { sideChat: true })),
      writes(gone, "unsent", "half a thou"),
      writes(old, "unsent", "an idea"),
      deletes(side),
      deletes(back),
      deletes(gone),
      deletes(old),
      pass("1 second"),
      hearsOf(side, "refused"),
      recentlyDeleted(back, gone, old),

      // An agent takes it out of the archive, and it is no deleted thread any more.
      Story.when(Thread.unarchive(back)),
      Story.when(Thread.delete(gone)),
      pass("1 second"),
      recentlyDeleted(old),
      reads(gone, "unsent", ""),
      isArchived(back, false),
      cannotRestore([gone], /deleted for good/),
      // It was in the archive before, so it goes back there.
      cannotRestore([gone, old], /^1 of 2 threads .+ The others are done\.$/),
      reads(old, "unsent", "an idea"),
      recentlyDeleted(),
      restores(back, old),
      isArchived(old, true),
      restart(pass("31 days")),
      isArchived(back, false),
      isArchived(old, true),
    );
  });

  it.effect("lets a thread go on that waits for its account, once it is back", () => {
    const kit = makeForkStory("trash-waits");
    const { story, pass, waits, deletes, restores } = kit;
    const { second } = story.providers;
    const [t, side] = [Thread.ref("waits"), Thread.ref("waits-side")];
    return story(
      works(t),
      Story.when(Thread.queue(t, "then the tests")),
      usedUp(t, 3 * HOUR_MS),
      Story.when(Thread.fork(t, side, { sideChat: true })),
      Story.when(Thread.send(side, "quick question")),
      Story.turnStarts(side, /quick question/),
      deletes(t),
      Story.turnInterrupts(side),
      pass("1 second"),
      waits(t),
      pass("1 hour"),
      Story.runs(t, ["failed", "queued:held"]),
      restores(t),
      pass("1 second"),
      // The owner may want to look at it first.
      waits(t, { reason: "accountUsedUp", inMinutes: 10 }),
      pass("10 minutes"),
      resumesOn(t, second),
      Story.emit(Provider.turnCompleted(t)),
      pass("1 second"),
      Story.turnStarts(t, /then the tests/, { provider: second }),
    );
  });

  it.effect("starts nothing by itself before the owner could look at the thread", () => {
    const kit = makeForkStory("trash-rests");
    const { story, pass, restart, settings, waits, act, move, deletes, restores } = kit;
    const { first, second } = story.providers;
    const [late, held, done] = [Thread.ref("late"), Thread.ref("held"), Thread.ref("done")];
    const moved = Thread.ref("moved");
    return story(
      settings({ waits: { accountUsedUp: null } }),
      works(late),
      works(held),
      works(moved),
      ...Story.runningTurn(done, "work"),
      Story.when(Thread.queue(done, "then the tests")),
      Story.emit(Provider.turnFailed(done, OVERLOADED)),
      pass("30 seconds"),
      goesOn(done, first),
      ...[late, held, moved].map((threadId) => usedUp(threadId, HOUR_MS)),
      pass("1 second"),
      act(late, { type: "hold" }),
      // The queue would go on in the same moment.
      Story.emit(Provider.turnCompleted(done)),
      ...[late, held, moved, done].map(deletes),
      pass("2 hours"),
      restores(late, held, moved, done),
      pass("1 second"),
      // The account has room again by now, which also ends the hold.
      waits(late, { reason: "accountUsedUp", inMinutes: 10 }),
      waits(held, { reason: "accountUsedUp", inMinutes: 10 }),
      act(held, { type: "hold" }),
      move(moved, selectionOf("second")),
      pass("1 second"),
      resumesOn(moved, second),
      pass("10 minutes"),
      resumesOn(late, first),
      restart(pass("1 day")),
      waits(held, { reason: "accountUsedUp", held: true, inMinutes: null }),
      Story.runs(held, ["failed"]),
      Story.runs(done, ["failed", "queued:held", "completed"]),
      act(held, { type: "goOnNow" }),
      resumesOn(held, first),
    );
  });

  it.effect("gives the owner time again for a guest's message or an error", () => {
    const kit = makeForkStory("trash-waits-anew");
    const { story, pass, settings, waits, deletes, restores } = kit;
    const { first, own } = story.providers;
    const [shared, busy] = [Thread.ref("shared"), Thread.ref("busy")];
    const threads = [shared, busy];
    return story(
      settings({ waits: { guestMessage: 5 } }),
      Story.when(Thread.create(shared, { modelSelection: selectionOf("own") })),
      guestWrites(shared, "Anna", "Does it work?"),
      Story.runningTurn(busy, "work"),
      Story.emit(Provider.turnFailed(busy, OVERLOADED)),
      pass("10 seconds"),
      ...threads.map(deletes),
      settings({ waits: { guestMessage: 30 } }),
      pass("1 hour"),
      waits(shared),
      waits(busy),
      restores(...threads),
      pass("1 second"),
      waits(shared, { reason: "guestMessage", inMinutes: 30 }),
      waits(busy, { reason: "temporaryError", inMinutes: 10 }),
      settings({ waits: { guestMessage: 0 } }),
      Story.advance("1 second"),
      waits(shared, { reason: "guestMessage", inMinutes: 10 }),
      pass("10 minutes"),
      resumesOn(busy, first),
      Story.turnStarts(shared, /Does it work\?$/, { provider: own }),
      Story.emit(Provider.turnFailed(busy, OVERLOADED)),
      pass("1 second"),
      waits(busy, { reason: "temporaryError", attempt: 2, inMinutes: 1 }),
    );
  });
});
