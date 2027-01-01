import { describe, it } from "@effect/vitest";
import { RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import { lateAnswerText } from "@t3tools/shared/fork/autoAnswer";

import {
  asks,
  guestWrites,
  HOUR_MS,
  makeForkStory,
  resumesOn,
  selectionOf,
  usedUp,
  works,
} from "../testkit/ForkKit.ts";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";

describe("Fork: phones hear of what threads need", () => {
  it.effect("announces automatic approval and honors a manual decline instead", () => {
    const { story, pass, phone, gets, answers, settings } = makeForkStory("push-permission");
    const { first } = story.providers;
    const t = Thread.ref("permission");
    return story(
      phone("mine"),
      settings({ waits: { permissionRequest: 5, permissionAction: "approve" } }),
      Story.when(Thread.create(t, { runtimeMode: "approval-required" })),
      Story.when(Thread.send(t, "check")),
      Story.turnStarts(t, "check"),
      Story.emit(Provider.approvalRequest(t, { id: "permission" })),
      pass("10 seconds"),
      gets("mine", { threadId: t, text: /will be approved at/, buttons: ["Allow", "Decline"] }),
      answers("mine", t, { tap: "Decline" }),
      Story.call(first.respondToRuntimeRequest, { threadId: t, decision: "decline" }),
      Story.succeed(first.respondToRuntimeRequest),
      pass("6 minutes"),
    );
  });

  it.effect("asks on the phone, and takes the answer from there", () => {
    const { story, pass, phone, gets, answers } = makeForkStory("push-question");
    const { first } = story.providers;
    const [t, typed] = [Thread.ref("asks"), Thread.ref("types")];
    return story(
      phone("mine"),
      works(t),
      asks(t, "ask", "Yes", "No"),
      pass("2 seconds"),
      gets("mine", {
        threadId: t,
        channel: "needsYou",
        silent: false,
        title: /^Question · /,
        text: /^Delete these\?\n1\. Yes: This means Yes\n2\. No: [^]*continues at \d\d:\d\d/,
        buttons: ["Yes", "No"],
        reply: "Reply",
      }),
      answers("mine", t, { tap: "No" }, { key: Buffer.alloc(32, 8).toString("base64") }),
      answers("mine", t, { tap: "No" }, { twice: true }),
      Story.call(first.respondToRuntimeRequest, {
        requestId: RuntimeRequestId.make("ask"),
        answers: { q: "No" },
      }),
      Story.succeed(first.respondToRuntimeRequest),
      pass("1 second"),
      gets("mine", "clear"),
      answers("mine", t, { tap: "Yes" }, { refusal: /already has an answer/ }),

      works(typed),
      asks(typed, "many", "Keep", "Remove", "Move them somewhere else", "Rename"),
      pass("2 seconds"),
      gets("mine", { buttons: ["1. Keep", "2. Remove"], reply: "Other…" }),
      answers("mine", typed, { text: "3" }),
      Story.call(first.respondToRuntimeRequest, { answers: { q: "Move them somewhere else" } }),
      Story.succeed(first.respondToRuntimeRequest),
    );
  });

  it.effect("still takes an answer after the agent went on without one", () => {
    const { story, pass, phone, gets, answers } = makeForkStory("push-late");
    const { first } = story.providers;
    const t = Thread.ref("late");
    const question = { question: "Delete these?" };
    return story(
      phone("mine"),
      works(t),
      asks(t, "ask", "Yes", "No"),
      pass("2 seconds"),
      gets("mine", { title: /^Question/ }),
      pass("10 minutes"),
      Story.call(first.respondToRuntimeRequest, { requestId: RuntimeRequestId.make("ask") }),
      Story.succeed(first.respondToRuntimeRequest),
      pass("1 second"),
      gets("mine", { title: /^Continued without you/, silent: true, buttons: ["Yes", "No"] }),
      answers("mine", t, { tap: "No" }),
      Story.call(first.steerTurn, { threadId: t, text: lateAnswerText([question], "No") }),
      Story.succeed(first.steerTurn),
      pass("1 second"),
      gets("mine", "clear"),
    );
  });

  it.effect(
    "tells once why threads of one account stopped, and moves them all with one tap",
    () => {
      const { story, pass, phone, gets, answers } = makeForkStory("push-stops");
      const { second } = story.providers;
      const [one, two] = [Thread.ref("one"), Thread.ref("two")];
      return story(
        phone("mine"),
        works(one),
        works(two),
        usedUp(one, 3 * HOUR_MS),
        pass("4 seconds"),
        gets("mine", {
          threadId: one,
          channel: "stopped",
          silent: false,
          text: /^first is used up\. Continues with second at \d\d:\d\d\./,
          buttons: ["Continue with second", "For all threads", "Wait for first"],
        }),
        usedUp(two, 3 * HOUR_MS),
        pass("4 seconds"),
        gets("mine", { threadId: two, silent: true }),
        answers("mine", one, { tap: "For all threads" }),
        resumesOn(one, second),
        pass("1 second"),
        resumesOn(two, second),
        pass("1 second"),
        gets("mine", "clear", "clear"),
      );
    },
  );

  it.effect("tells of a result that nobody has seen, and sends a reply", () => {
    const { story, pass, phone, gets, answers } = makeForkStory("push-finished");
    const t = Thread.ref("finishes");
    return story(
      phone("mine"),
      phone("quiet", { finished: false }),
      works(t),
      Story.emit(Provider.assistantMessage(t, "## Done\n\nThe **tests** pass.")),
      Story.emit(Provider.turnCompleted(t)),
      pass("3 seconds"),
      gets("mine"),
      pass("3 seconds"),
      gets("mine", { channel: "finished", text: "Done\nThe tests pass.", reply: "Reply" }),
      gets("quiet"),
      answers("mine", t, { text: "And now the docs" }, { twice: true }),
      Story.turnStarts(t, /And now the docs/),
      Story.emit(Provider.assistantMessage(t, "The docs are done.")),
      Story.emit(Provider.turnCompleted(t)),
      pass("6 seconds"),
      gets("mine", "clear", { text: "The docs are done." }),
      Story.when(Thread.visit(t)),
      pass("1 second"),
      gets("mine", "clear"),
      Story.when(Thread.markUnread(t)),
      pass("10 seconds"),
      gets("mine"),
    );
  });

  it.effect("shows what guests wrote, and sends it on with one tap", () => {
    const { story, pass, phone, gets, answers } = makeForkStory("push-guests");
    const t = Thread.ref("shared");
    const question = "Does it work offline?";
    return story(
      phone("mine"),
      works(t),
      Story.emit(Provider.turnCompleted(t)),
      pass("6 seconds"),
      gets("mine", { title: /^Finished/, silent: false }),
      guestWrites(t, "Anna", question),
      pass("4 seconds"),
      gets("mine", {
        about: "guests",
        title: /^Message from Anna · /,
        text: question,
        silent: false,
        buttons: ["Send (unlocked)", "Dismiss"],
        reply: null,
      }),
      guestWrites(t, "Ben", "Yes?"),
      pass("4 seconds"),
      // Who wrote what is only sure in the app, so nothing goes to the agent from here.
      gets("mine", {
        title: /^2 messages from guests · /,
        silent: true,
        buttons: ["Dismiss all"],
      }),
      answers("mine", t, { tap: "Dismiss all" }),
      pass("1 second"),
      gets("mine", "clear guests"),

      // A phone may not show all of it.
      ...["x".repeat(200), "W".repeat(100), "Hello\n\n\n\n\n\nand this"].flatMap((text) => [
        guestWrites(t, "Anna", text),
        pass("4 seconds"),
        gets("mine", { silent: false, buttons: ["Dismiss"] }),
        answers("mine", t, { tap: "Dismiss" }),
        pass("1 second"),
        gets("mine", "clear guests"),
      ]),

      guestWrites(t, "Anna", "First"),
      guestWrites(t, "Anna", "Second"),
      pass("4 seconds"),
      gets("mine", { title: /^2 messages from Anna · /, text: "First\nSecond" }),
      answers("mine", t, { tap: "Send all" }),
      Story.turnStarts(t, "Message from guest Anna, sent by the owner:\n\nFirst"),
      Story.emit(Provider.turnCompleted(t)),
      Story.turnStarts(t, /Second$/),
      pass("1 second"),
      gets("mine", "clear", "clear guests"),

      // What a guest writes hides nothing that the thread has to say.
      guestWrites(t, "Ben", "Hello"),
      usedUp(t, 3 * HOUR_MS),
      pass("4 seconds"),
      gets("mine", { title: /^Stopped · / }, { about: "guests", title: /^Message from Ben/ }),
      answers("mine", t, { tap: "Dismiss" }),
      pass("1 second"),
      gets("mine", "clear guests"),
    );
  });

  it.effect("makes no sound for the end of a turn that a guest started", () => {
    const { story, pass, phone, gets, settings } = makeForkStory("push-guest-turn");
    const { own } = story.providers;
    const t = Thread.ref("direct");
    return story(
      phone("mine"),
      settings({ waits: { guestMessage: 0 } }),
      Story.when(Thread.create(t, { modelSelection: selectionOf("own") })),
      guestWrites(t, "Anna", "Does it work?"),
      pass("1 second"),
      Story.turnStarts(t, /Does it work/, { provider: own }),
      Story.emit(Provider.turnCompleted(t)),
      pass("6 seconds"),
      gets("mine", { title: /^Finished · /, silent: true }),
    );
  });

  it.effect("neither loses nor repeats a notification", () => {
    const { story, pass, phone, gets, posts, google, restart, signsOut } =
      makeForkStory("push-sure");
    const [old, t, next] = [Thread.ref("old"), Thread.ref("sure"), Thread.ref("next")];
    const finishes = (threadId: typeof t) =>
      [works(threadId), Story.emit(Provider.turnCompleted(threadId)), pass("6 seconds")].flat();
    return story(
      finishes(old),
      phone("mine"),
      phone("other"),
      posts("mine", { type: "test" }),
      pass("1 minute"),
      gets("mine", "test"),
      google("down"),
      finishes(t),
      google("works"),
      pass("1 minute"),
      gets("mine", { threadId: t }),
      restart(),
      pass("1 minute"),
      gets("mine"),
      posts("mine", { type: "sendAgain" }),
      pass("1 minute"),
      gets("mine", { threadId: t }),
      gets("other", { threadId: t }),
      posts("other", { type: "remove" }),
      signsOut("mine"),
      finishes(next),
      gets("mine"),
      gets("other"),
    );
  });
});
