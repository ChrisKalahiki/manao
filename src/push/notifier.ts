import type { HubItem } from "../core/types.js";
import { errorMessage } from "../error-message.js";
import type { QuietHours } from "../hub/config.js";
import type { HealthQueries } from "../store/health.js";
import type { ItemQueries } from "../store/items.js";
import { attentionPush, attentionRises, inQuietHours, itemKey, quietHoursEnd } from "./attention.js";
import { checkOutages, type Outage } from "./outage.js";
import type { Pusher } from "./pusher.js";

export interface NotifierOptions {
  pusher: Pusher;
  /** Read when a batch is sent, so a Push names only Items still raising Attention, as they are then. */
  items: ItemQueries;
  /** Read on every check, and when a batch is sent, so a Push names only Sources still Unhealthy. */
  health: HealthQueries;
  quietHours: QuietHours;
  now: () => Date;
  log: (line: string) => void;
  /** How long rises gather into one Push. Default 30 seconds. */
  batchMs?: number;
  /** How often the Sources' Health is checked. Default 1 minute. */
  checkMs?: number;
}

/** Pushes what newly needs the user (Items raising Attention, Sources Unhealthy for 15 minutes), batched and held through quiet hours. */
export interface Notifier {
  /** After each successful replace of one Source's Items of one type. Never throws. */
  written(source: string, type: string, items: readonly HubItem[]): void;
  /** Cancels what is waiting and waits for Pushes in flight. */
  stop(): Promise<void>;
}

const DEFAULT_BATCH_MS = 30_000;
const DEFAULT_CHECK_MS = 60_000;

/**
 * `stored` is what the store holds at startup: Attention already raised there
 * counts as pushed. A Source's outage is timed from when the notifier first sees it.
 */
export function createNotifier(opts: NotifierOptions, stored: readonly HubItem[]): Notifier {
  const batchMs = opts.batchMs ?? DEFAULT_BATCH_MS;
  const raisedBy = new Map<string, ReadonlySet<string>>();
  for (const item of stored) {
    if (!item.attention) continue;
    const group = groupKey(item.source, item.type);
    raisedBy.set(group, new Set([...(raisedBy.get(group) ?? []), itemKey(item)]));
  }
  let outages: ReadonlyMap<string, Outage> = new Map();
  const pendingItems = new Set<string>();
  const pendingSources = new Set<string>();
  const inFlight = new Set<Promise<void>>();
  let timer: NodeJS.Timeout | undefined;

  const schedule = (ms: number) => {
    timer = setTimeout(flush, ms);
  };
  const batch = () => {
    if (timer === undefined && pendingItems.size + pendingSources.size > 0) schedule(batchMs);
  };

  function flush() {
    timer = undefined;
    try {
      const at = opts.now();
      if (inQuietHours(at, opts.quietHours)) {
        schedule(quietHoursEnd(at, opts.quietHours).getTime() - at.getTime());
        return;
      }
      const items = opts.items.list({ attention: true }).filter((item) => pendingItems.has(itemKey(item)));
      const sources = opts.health.list().filter((health) => !health.healthy && pendingSources.has(health.source));
      pendingItems.clear();
      pendingSources.clear();
      if (items.length + sources.length === 0) return;
      const sent = opts.pusher.send(attentionPush(items, at, sources)).finally(() => inFlight.delete(sent));
      inFlight.add(sent);
    } catch (error) {
      opts.log(`manao: could not send a Push about what needs you (${errorMessage(error)})`);
    }
  }

  const check = () => {
    try {
      const result = checkOutages(outages, opts.health.list(), opts.now());
      outages = result.outages;
      for (const source of result.due) pendingSources.add(source);
      batch();
    } catch (error) {
      opts.log(`manao: could not check the Sources' Health for a Push (${errorMessage(error)})`);
    }
  };
  check();
  const checkTimer = setInterval(check, opts.checkMs ?? DEFAULT_CHECK_MS);

  return {
    written(source, type, items) {
      try {
        const group = groupKey(source, type);
        const { rises, raised } = attentionRises(raisedBy.get(group) ?? new Set(), items);
        raisedBy.set(group, raised);
        for (const item of rises) pendingItems.add(itemKey(item));
        batch();
      } catch (error) {
        opts.log(`manao: could not compare Attention for ${source} (${errorMessage(error)})`);
      }
    },
    async stop() {
      clearInterval(checkTimer);
      clearTimeout(timer);
      timer = undefined;
      await Promise.all(inFlight);
    },
  };
}

const groupKey = (source: string, type: string) => JSON.stringify([source, type]);
