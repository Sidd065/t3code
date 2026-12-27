/**
 * What one machine heard about an account is true on the others too. No machine knows the others,
 * so the clients pass it on, and a thread does not first run into a limit that is known elsewhere.
 */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ForkAccountMark, ForkAccountsNews } from "@t3tools/contracts/fork/accounts";
import type { ServerProvider } from "@t3tools/contracts/server";
import { newestMark, readAt } from "@t3tools/shared/fork/accounts";

import { sameData } from "../state/sameData.ts";
import type { ForkMachine } from "./machines.ts";

export interface AccountNews {
  readonly environmentId: EnvironmentId;
  readonly input: { readonly accounts: ForkAccountsNews };
}

const tokenOf = ({ usageLimits }: ServerProvider) => usageLimits?.credentialFingerprint;

/** Undefined for an account that cannot be recognised on another machine. */
function identityOf(provider: ServerProvider): string | undefined {
  const { email, workspaceId } = provider.auth;
  const name = tokenOf(provider) ?? (email && `${email.toLowerCase()}:${workspaceId ?? ""}`);
  return name && `${provider.driver}:${name}`;
}

/** All machines share a token. Any other sign-in belongs to its machine, and can end on that one only. */
function sharedMark(provider: ServerProvider, mark: ForkAccountMark): ForkAccountMark {
  if (tokenOf(provider) !== undefined) return mark;
  const { signedOut: _signedOut, signedInAt: _signedInAt, ...shared } = mark;
  return shared;
}

/** What each machine does not know yet. */
export function accountNews(machines: ReadonlyArray<ForkMachine>): ReadonlyArray<AccountNews> {
  const places = machines
    .filter(({ settings }) => settings !== null)
    .flatMap(({ environmentId, providers, marks }) =>
      providers.flatMap((provider) => {
        const identity = identityOf(provider);
        const mark = marks[provider.instanceId] ?? {};
        return identity === undefined ? [] : [{ environmentId, provider, mark, identity }];
      }),
    );
  const news = new Map<EnvironmentId, ForkAccountsNews>();
  for (const account of Map.groupBy(places, ({ identity }) => identity).values()) {
    const all = account.reduce(
      (known: ForkAccountMark, { provider, mark }) => newestMark(known, sharedMark(provider, mark)),
      {},
    );
    const newest = account.reduce((best, place) =>
      readAt(place.provider.usageLimits) > readAt(best.provider.usageLimits) ? place : best,
    ).provider;
    for (const { environmentId, provider, mark } of account) {
      const hasNewMark = !sameData(newestMark(mark, all), mark);
      // Even the same limits, read later, tell a machine that a refused token works again.
      const isRefused = provider.auth.status === "unauthenticated" || mark.signedOut !== undefined;
      // T3 Code asks the provider itself about the limits of every other sign-in.
      const hasNewLimits =
        tokenOf(provider) !== undefined &&
        readAt(newest.usageLimits) > readAt(provider.usageLimits) &&
        (isRefused || !sameData(newest.usageLimits?.windows, provider.usageLimits?.windows));
      if (!hasNewMark && !hasNewLimits) continue;
      news.set(environmentId, {
        ...news.get(environmentId),
        [provider.instanceId]: {
          ...(hasNewMark ? { mark: all } : {}),
          ...(hasNewLimits && newest.usageLimits ? { limits: newest.usageLimits } : {}),
        },
      });
    }
  }
  return [...news].map(([environmentId, accounts]) => ({ environmentId, input: { accounts } }));
}
