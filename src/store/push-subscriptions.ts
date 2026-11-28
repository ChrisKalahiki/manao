import type { StoreContext } from "./context.js";

// Not per Source, so upkeep never removes these rows; a subscription leaves when its device turns Push off or its push service says it is gone.
export const PUSH_SUBSCRIPTIONS_SCHEMA = `
  CREATE TABLE IF NOT EXISTS push_subscriptions (
    endpoint   TEXT PRIMARY KEY,
    p256dh     TEXT NOT NULL,
    auth       TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
`;

/** A device's Web Push subscription, as its browser's `PushSubscription.toJSON()` gives it. */
export interface PushSubscriptionKeys {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface StoredPushSubscription extends PushSubscriptionKeys {
  createdAt: string;
}

export interface PushSubscriptionQueries {
  /** Oldest first. */
  list(): StoredPushSubscription[];
}

/** The push subscriptions slice of the Store; only the hub's API writes it (ADR 0003). */
export interface PushSubscriptionsPart {
  readonly pushSubscriptions: PushSubscriptionQueries & {
    /**
     * Stores a subscription, or replaces the keys of one with the same
     * endpoint (keeping when it was first added); whether the endpoint is new.
     */
    add(subscription: PushSubscriptionKeys): boolean;
    /** Whether a subscription with that endpoint was there to remove. */
    remove(endpoint: string): boolean;
  };
}

interface Row {
  endpoint: string;
  p256dh: string;
  auth: string;
  created_at: string;
}

export function pushSubscriptionsPart({ db, now }: StoreContext): PushSubscriptionsPart {
  const upsert = db.prepare(
    `INSERT INTO push_subscriptions (endpoint, p256dh, auth, created_at) VALUES (@endpoint, @p256dh, @auth, @createdAt)
     ON CONFLICT (endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth`,
  );
  const remove = db.prepare<[string]>("DELETE FROM push_subscriptions WHERE endpoint = ?");
  const exists = db.prepare<[string], number>("SELECT 1 FROM push_subscriptions WHERE endpoint = ?").pluck();
  const select = db.prepare<[], Row>("SELECT endpoint, p256dh, auth, created_at FROM push_subscriptions ORDER BY created_at, endpoint");

  return {
    pushSubscriptions: {
      list: () =>
        select.all().map((row) => ({ endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth }, createdAt: row.created_at })),
      add: db.transaction(({ endpoint, keys }: PushSubscriptionKeys) => {
        const isNew = exists.get(endpoint) === undefined;
        upsert.run({ endpoint, p256dh: keys.p256dh, auth: keys.auth, createdAt: now().toISOString() });
        return isNew;
      }),
      remove: (endpoint) => remove.run(endpoint).changes > 0,
    },
  };
}
