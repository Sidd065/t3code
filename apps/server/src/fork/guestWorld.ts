/**
 * T3 Code's guest service, once for each guest of a link. It finds one thread, with this guest's
 * messages alone and without what the link does not show. Every request of the guest reads through
 * here, so nothing else on the machine is within reach.
 */
import type { ForkGuest, ForkShareRights } from "@t3tools/contracts/fork/shares";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2DomainEvent,
} from "@t3tools/contracts/orchestrationV2";
import { guestsMayReach, mailboxId, SHARE_WITHOUT_END } from "@t3tools/shared/fork/shares";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as PayloadSigner from "../auth/PayloadSigner.ts";
import { base64UrlEncode } from "../auth/utils.ts";
import { CloudManagedEndpointRuntime } from "../cloud/ManagedEndpointRuntime.ts";
import * as GuestShareService from "../guest/GuestShareService.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import type { Visit } from "./ForkShares.ts";
import * as messagesOnly from "./messagesOnly.ts";
import * as waitActions from "./waitActions.ts";

type Threads = Orchestrator.OrchestratorV2["Service"];
/** All that T3 Code's service asks about a thread. A call that is not here fails the request. */
type Calls = Pick<
  Threads,
  | "dispatch"
  | "getThreadRecords"
  | "getThreadSnapshotWindow"
  | "streamStoredEventsFrom"
  | "getTurnItem"
  | "getTimelinePage"
  | "getThreadHistoryPage"
  | "getThreadEventSequence"
>;
type ThreadEvent = Extract<
  OrchestrationV2DomainEvent,
  { readonly payload: OrchestrationV2AppThread }
>;

/** The one address that the service compares with itself. */
const HOST = "guests";

const same = <A>(record: A): A => record;
const everything: Omit<typeof messagesOnly, "isBlank"> = {
  threadRecord: same,
  records: same,
  turnItem: same,
  visibleRow: same,
  projection: same,
  historyPage: same,
  eventRecord: same,
};

/** What T3 Code's service signs for the cookie of a guest. */
const claimsOf = ({ threadId, id: shareId }: Visit["link"]) =>
  base64UrlEncode(JSON.stringify({ kind: "session", threadId, shareId }));

const changesThread = (event: OrchestrationV2DomainEvent): event is ThreadEvent =>
  event.type.startsWith("thread.") && "modelSelection" in event.payload;

export interface GuestWorld {
  readonly service: GuestShareService.GuestShareService["Service"];
  /** What the guest shows T3 Code's service in place of its own cookie. */
  readonly session: string;
  /** What the guest can do at present. */
  readonly rights: Effect.Effect<ForkShareRights>;
}

export const make = Effect.gen(function* () {
  const context = yield* Effect.context<Layer.Services<typeof GuestShareService.layer>>();
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const registry = yield* ProviderRegistry.ProviderRegistry;
  const settings = yield* ServerSettings.ServerSettingsService;
  const tunnel = yield* CloudManagedEndpointRuntime;
  const signer = yield* PayloadSigner.make("guest-share-signing-key");
  const actions = yield* waitActions.make;

  return Effect.fn("guestWorld.make")(function* ({ link, guest }: Visit) {
    const { threadId } = link;
    const shown = link.shows === "messages" ? messagesOnly : everything;
    let present: OrchestrationV2AppThread | undefined;

    /** Nobody can write to an archived thread, and a thread can move to an account that is only for its owner. */
    const rightsIn = (thread: OrchestrationV2AppThread) =>
      Effect.map(registry.getProviders, (accounts): ForkShareRights => {
        if (thread.archivedAt !== null) return "read";
        return link.rights === "direct" && !guestsMayReach(accounts, thread.modelSelection)
          ? "ask"
          : link.rights;
      });
    const rights = Effect.suspend(() =>
      present === undefined ? Effect.succeed(link.rights) : rightsIn(present),
    );

    const threadOf = (thread: OrchestrationV2AppThread): OrchestrationV2AppThread => {
      present = thread;
      return shown.threadRecord({
        ...thread,
        archivedAt: null,
        guestShare: {
          id: link.id,
          host: HOST,
          createdAt: link.createdAt,
          expiresAt: link.expiresAt ?? SHARE_WITHOUT_END,
          guestName: guest.name,
          messages: (thread.guestShare?.messages ?? []).filter(
            (message) => message.guest?.guestId === guest.id,
          ),
        },
      });
    };

    /** The events of one open page. It gets no news twice, such as what other guests wrote. */
    const makeEventFilter = () => {
      let last: unknown;
      const blanks = new Map<string, string>();
      return (event: OrchestrationV2DomainEvent): OrchestrationV2DomainEvent | null => {
        if (changesThread(event)) {
          const payload = threadOf(event.payload);
          const { archivedAt, modelSelection } = event.payload;
          // The guest's rights follow from the other two, also where the thread does not show them.
          const news = { thread: { ...payload, updatedAt: null }, archivedAt, modelSelection };
          const isNews = !Equal.equals(last, news);
          last = news;
          if (event.type === "thread.deleted") return { ...event, payload };
          return isNews ? { ...event, type: "thread.metadata-updated", payload } : null;
        }
        const passes = shown.eventRecord(event);
        if (passes?.type !== "turn-item.updated" || !messagesOnly.isBlank(passes.payload)) {
          return passes;
        }
        const { id, status } = passes.payload;
        if (blanks.get(id) === status) return null;
        blanks.set(id, status);
        return passes;
      };
    };

    const calls: Calls = {
      dispatch: Effect.fnUntraced(function* (command) {
        if (command.type !== "thread.guest-message.submit") {
          return yield* Effect.die(new Error(`A guest cannot do ${command.type}.`));
        }
        const { thread } = yield* orchestrator.getThreadRecords(threadId, []);
        const isDirect = (yield* rightsIn(thread)) === "direct";
        const author: ForkGuest = { linkId: link.id, guestId: guest.id, name: guest.name };
        const shareId = mailboxId(threadId);
        const result = yield* orchestrator.dispatch({
          ...command,
          threadId,
          shareId,
          guest: author,
        });
        if (isDirect) {
          const { guestMessageId: id, attachments } = command;
          // A message that cannot go now waits for the owner like any other.
          yield* actions
            .sendGuestMessage(threadId, { id, attachments }, "server")
            .pipe(
              Effect.catch((cause) => Effect.logWarning("fork.guest-message-waits", { cause })),
            );
        }
        return result;
      }),
      getThreadRecords: (_threadId, fields, filter) =>
        Effect.map(orchestrator.getThreadRecords(threadId, fields, filter), (records) =>
          shown.records({ ...records, thread: threadOf(records.thread) }),
        ),
      getThreadSnapshotWindow: (_threadId, options) =>
        Effect.map(
          orchestrator.getThreadSnapshotWindow(threadId, options),
          ({ schemaVersion, snapshotSequence, projection }) => ({
            schemaVersion,
            snapshotSequence,
            projection: shown.projection({ ...projection, thread: threadOf(projection.thread) }),
          }),
        ),
      streamStoredEventsFrom: (input) =>
        Stream.suspend(() => {
          const filter = makeEventFilter();
          return orchestrator.streamStoredEventsFrom({ ...input, threadId }).pipe(
            Stream.map((stored) => {
              const event = filter(stored.event);
              return event === null ? [] : [{ ...stored, event }];
            }),
            Stream.flattenIterable,
          );
        }),
      getTurnItem: ({ itemId }) =>
        Effect.map(orchestrator.getTurnItem({ threadId, itemId }), (item) =>
          item === null ? null : shown.turnItem(item),
        ),
      getTimelinePage: (_threadId, options) =>
        Effect.map(orchestrator.getTimelinePage(threadId, options), (page) => ({
          ...page,
          items: page.items.map(shown.visibleRow),
        })),
      getThreadHistoryPage: (_threadId, cursor) =>
        Effect.map(orchestrator.getThreadHistoryPage(threadId, cursor), shown.historyPage),
      getThreadEventSequence: () => orchestrator.getThreadEventSequence(threadId),
    };

    const own = context.pipe(
      Context.add(Orchestrator.OrchestratorV2, calls as Threads),
      Context.add(ServerSettings.ServerSettingsService, {
        ...settings,
        getSettings: Effect.map(settings.getSettings, (present) => ({
          ...present,
          guestSharingEnabled: true,
        })),
      }),
      Context.add(CloudManagedEndpointRuntime, {
        ...tunnel,
        inspectConnector: Effect.map(DateTime.now, (now) => ({
          pid: 0,
          readyConnections: 1,
          hostname: HOST,
          origin: null,
          protocol: null,
          connectedOrConfiguredAt: Effect.succeed(DateTime.toEpochMillis(now)),
        })),
      }),
    );
    // A second instance needs a layer that is not the one the server built already.
    const services = yield* Layer.build(Layer.fresh(GuestShareService.layer)).pipe(
      Effect.provideContext(own),
    );
    const claims = claimsOf(link);
    return {
      service: Context.get(services, GuestShareService.GuestShareService),
      session: `${claims}.${yield* Effect.orDie(signer.sign(claims))}`,
      rights,
    } satisfies GuestWorld;
  });
});
