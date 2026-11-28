import type { HubItem } from "../core/types.js";
import { errorMessage } from "../error-message.js";
import type { QuietHours } from "../hub/config.js";
import type { ItemQueries } from "../store/items.js";
import { attentionPush, attentionRises, inQuietHours, itemKey, quietHoursEnd } from "./attention.js";
import type { Pusher } from "./pusher.js";

export interface AttentionNotifierOptions {
  pusher: Pusher;
  /** Read when a batch is sent, so a Push names only Items still raising Attention, as they are then. */
  items: ItemQueries;
  quietHours: QuietHours;
  now: () => Date;
  log: (line: string) => void;
  /** How long rises gather into one Push. Default 30 seconds. */
  batchMs?: number;
}

/** Pushes the Items that newly raise Attention, batched and held through quiet hours. */
export interface AttentionNotifier {
  /** After each successful replace of one Source's Items of one type. Never throws. */
  written(source: string, type: string, items: readonly HubItem[]): void;
  /** Cancels what is waiting and waits for Pushes in flight. */
  stop(): Promise<void>;
}

const DEFAULT_BATCH_MS = 30_000;

/** `stored` is what the store holds at startup: Attention already raised there counts as pushed. */
export function createAttentionNotifier(opts: AttentionNotifierOptions, stored: readonly HubItem[]): AttentionNotifier {
  const batchMs = opts.batchMs ?? DEFAULT_BATCH_MS;
  const raisedBy = new Map<string, ReadonlySet<string>>();
  for (const item of stored) {
    if (!item.attention) continue;
    const group = groupKey(item.source, item.type);
    raisedBy.set(group, new Set([...(raisedBy.get(group) ?? []), itemKey(item)]));
  }
  const pending = new Set<string>();
  const inFlight = new Set<Promise<void>>();
  let timer: NodeJS.Timeout | undefined;

  const schedule = (ms: number) => {
    timer = setTimeout(flush, ms);
  };

  function flush() {
    timer = undefined;
    try {
      const at = opts.now();
      if (inQuietHours(at, opts.quietHours)) {
        schedule(quietHoursEnd(at, opts.quietHours).getTime() - at.getTime());
        return;
      }
      const still = opts.items.list({ attention: true }).filter((item) => pending.has(itemKey(item)));
      pending.clear();
      if (still.length === 0) return;
      const sent = opts.pusher.send(attentionPush(still, at)).finally(() => inFlight.delete(sent));
      inFlight.add(sent);
    } catch (error) {
      opts.log(`manao: could not send a Push about what needs you (${errorMessage(error)})`);
    }
  }

  return {
    written(source, type, items) {
      try {
        const group = groupKey(source, type);
        const { rises, raised } = attentionRises(raisedBy.get(group) ?? new Set(), items);
        raisedBy.set(group, raised);
        for (const item of rises) pending.add(itemKey(item));
        if (pending.size > 0 && timer === undefined) schedule(batchMs);
      } catch (error) {
        opts.log(`manao: could not compare Attention for ${source} (${errorMessage(error)})`);
      }
    },
    async stop() {
      clearTimeout(timer);
      timer = undefined;
      await Promise.all(inFlight);
    },
  };
}

const groupKey = (source: string, type: string) => JSON.stringify([source, type]);
