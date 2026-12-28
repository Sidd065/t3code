import { assert, describe, it } from "@effect/vitest";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";

import { HOUR_MS, makeForkStory, resumesOn, usedUp, works } from "../testkit/ForkKit.ts";
import { Provider, type Steps, Story, Thread } from "../testkit/story/Story.ts";

const isArchived = (threadId: ThreadId, expected: boolean): Steps =>
  Story.projection(threadId, ({ thread }) => {
    assert.equal(thread.archivedAt !== null, expected);
    assert.isNull(thread.deletedAt);
  });
const isGone = (threadId: ThreadId): Steps =>
  Story.projection(threadId, ({ thread }) => assert.isNotNull(thread.deletedAt));
const rests = (threadId: ThreadId): Steps => [
  ...Story.runningTurn(threadId, "short work"),
  Story.emit(Provider.turnCompleted(threadId)),
];

describe("Fork: deleted threads can come back", () => {
  it.effect("ends what runs in the thread, and brings it back with all it had", () => {
    const kit = makeForkStory("trash-journey");
    const { story, pass, restart, writes, reads, scheduled, active } = kit;
    const { deletes, hearsOf, recentlyDeleted, restores } = kit;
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
      // The app empties the field of a deleted thread.
      writes(t, "unsent", ""),

      restart(pass("29 days")),
      restores(t),
      isArchived(t, false),
      recentlyDeleted(),
      active("nightly", "nightly elsewhere"),
      reads(t, "note", "see the ticket"),
      reads(t, "unsent", "then the tests\n\nand the docs\n\nhalf a thou"),
      restart(pass("2 days")),
      isArchived(t, false),
      // The owner stopped it, so nothing goes on by itself.
      Story.projection(t, ({ runs }) =>
        assert.deepEqual(
          runs.map(({ status }) => status),
          ["interrupted", "cancelled", "cancelled", "cancelled"],
        ),
      ),
    );
  });

  it.effect("takes its side chats along, and no other thread of the family", () => {
    const { story, pass, deletes, restores } = makeForkStory("trash-family");
    const t = Thread.ref("family");
    const side = Thread.ref("family-side");
    const fork = Thread.ref("family-fork");
    const sideOfFork = Thread.ref("family-fork-side");
    const asks = (threadId: ThreadId): Steps => [
      Story.when(Thread.send(threadId, "quick question")),
      Story.call(Provider.forkThread, { threadId }),
      Story.succeed(Provider.forkThread),
      ...Story.turnStarts(threadId, /quick question/),
    ];
    return story(
      rests(t),
      Story.when(Thread.fork(t, side, { sideChat: true }), Thread.fork(t, fork)),
      asks(fork),
      Story.when(Thread.fork(fork, sideOfFork, { sideChat: true })),
      Story.when(Thread.send(sideOfFork, "quick question")),
      Story.turnStarts(sideOfFork, /quick question/),
      asks(side),
      deletes(t),
      Story.turnInterrupts(side),
      pass("1 second"),
      isArchived(t, true),
      isArchived(side, true),
      Story.runs(side, ["interrupted"]),
      isArchived(fork, false),
      isArchived(sideOfFork, false),
      Story.runs(fork, ["running"]),
      Story.runs(sideOfFork, ["running"]),
      restores(t),
      isArchived(t, false),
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
      pass("10 seconds"),
      hearsOf(t, "kept"),
      recentlyDeleted(t),
      isArchived(t, false),
      restart(),
      pass("1 minute"),
      isArchived(t, true),
      recentlyDeleted(t),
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
    const { deletes, hearsOf, recentlyDeleted, restores } = kit;
    const back = Thread.ref("back");
    const gone = Thread.ref("gone");
    const old = Thread.ref("old");
    const side = Thread.ref("side");
    return story(
      rests(back),
      rests(gone),
      rests(old),
      Story.when(Thread.archive(old), Thread.fork(gone, side, { sideChat: true })),
      writes(back, "unsent", "half a thou"),
      writes(old, "unsent", "an idea"),
      deletes(side),
      deletes(back),
      deletes(gone),
      deletes(old),
      pass("1 second"),
      hearsOf(side, "refused"),
      recentlyDeleted(back, gone, old),

      // An agent takes it out of the archive, and it is no deleted thread any more.
      writes(back, "unsent", ""),
      writes(back, "unsent", "written elsewhere"),
      Story.when(Thread.unarchive(back)),
      Story.when(Thread.delete(gone)),
      pass("1 second"),
      recentlyDeleted(old),
      restores(back),
      isArchived(back, false),
      reads(back, "unsent", "half a thou\n\nwritten elsewhere"),
      // It was in the archive before, so it goes back there.
      restores(old),
      reads(old, "unsent", "an idea"),
      recentlyDeleted(),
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
    const t = Thread.ref("waits");
    return story(
      works(t),
      usedUp(t, 3 * HOUR_MS),
      pass("1 second"),
      deletes(t),
      pass("1 second"),
      waits(t),
      pass("1 hour"),
      Story.runs(t, ["failed"]),
      restores(t),
      pass("1 second"),
      resumesOn(t, second),
    );
  });
});
