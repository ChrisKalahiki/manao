/**
 * The pure rule behind Pushes about Sources: when an Unhealthy Source has been
 * so long enough to be worth a Push, and once per outage.
 */

/** How long a Source stays Unhealthy before a Push names it; brief failures recover by themselves. */
export const OUTAGE_PUSH_MS = 15 * 60_000;

/** One Source's current outage as the notifier has seen it. */
export interface Outage {
  /** When it was first seen Unhealthy, ms since the epoch. */
  since: number;
  /** Whether this outage has been pushed. */
  pushed: boolean;
}

export interface OutageCheck {
  /** Every Source seen Unhealthy now: the next check's `before`. */
  outages: Map<string, Outage>;
  /** The Sources whose outage just reached 15 minutes. */
  due: string[];
}

/**
 * Judges the Sources' Health as it stands at `now` against the outages seen
 * before. A Healthy Source ends its outage, so failing again starts a new one;
 * a Source no longer listed (removed from the config) is forgotten.
 */
export function checkOutages(
  before: ReadonlyMap<string, Outage>,
  health: readonly { source: string; healthy: boolean }[],
  now: Date,
): OutageCheck {
  const outages = new Map<string, Outage>();
  const due: string[] = [];
  for (const { source, healthy } of health) {
    if (healthy) continue;
    const outage = before.get(source) ?? { since: now.getTime(), pushed: false };
    const reached = !outage.pushed && now.getTime() - outage.since >= OUTAGE_PUSH_MS;
    if (reached) due.push(source);
    outages.set(source, reached ? { ...outage, pushed: true } : outage);
  }
  return { outages, due };
}
