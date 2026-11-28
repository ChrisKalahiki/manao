import { z } from "zod";
import { base64urlBytes } from "../push/keys.js";
import type { Pusher } from "../push/pusher.js";
import { ParamError, readParams } from "../query/params.js";
import type { PushSubscriptionsPart } from "../store/push-subscriptions.js";

/**
 * The API's only writes (ADR 0003): a device registering its push
 * subscription and removing it. Nothing else here writes, and these write
 * only push subscriptions.
 */

export const PUSH_KEY_PATH = "/api/push/key";
export const PUSH_SUBSCRIPTION_PATH = "/api/push/subscription";
/** The methods `PUSH_SUBSCRIPTION_PATH` takes; every other path takes GET only. */
export const SUBSCRIPTION_METHODS = ["POST", "DELETE"] as const;
export type SubscriptionMethod = (typeof SUBSCRIPTION_METHODS)[number];
/** A subscription's JSON is about 500 bytes; anything far past it is not one. */
export const MAX_BODY_BYTES = 4096;

/** What the API needs when `push` is on. */
export interface PushApi {
  publicKey: string;
  pusher: Pusher;
}

export interface PushKeyResult {
  /** The hub's VAPID public key, base64url: the `applicationServerKey` a device subscribes with. */
  publicKey: string;
}

/** The confirmation a device gets when it turns Push on, so the user sees it works. */
export const PUSH_ON_MESSAGE = { title: "Manaʻo", body: "Notifications are on for this device.", tag: "manao:push-on" };

const MAX_ENDPOINT_LENGTH = 2048;

// The hub POSTs to whatever endpoint is stored, so only an https: URL is taken.
const endpoint = z
  .string({ error: "must be a string" })
  .max(MAX_ENDPOINT_LENGTH, `must be at most ${MAX_ENDPOINT_LENGTH} characters`)
  .refine((text) => URL.canParse(text) && new URL(text).protocol === "https:", "must be an https: URL");

/** `PushSubscription.toJSON()` as a browser sends it; `expirationTime` and anything else it adds are ignored. */
const subscribeBody = z.object(
  {
    endpoint,
    keys: z.object(
      {
        // A P-256 point and a 16-byte secret, as every browser makes them.
        p256dh: base64urlBytes(65),
        auth: base64urlBytes(16),
      },
      { error: "must be an object" },
    ),
  },
  { error: "must be a JSON object" },
);

const unsubscribeBody = z.object({ endpoint: z.string({ error: "must be a string" }) }, { error: "must be a JSON object" });

export function pushKey(query: URLSearchParams, push: PushApi): PushKeyResult {
  readParams(query, {});
  return { publicKey: push.publicKey };
}

/**
 * Applies a POST or DELETE whose body is `json`; a body off its shape is a
 * ParamError naming the field. A device POSTs its subscription on every visit
 * to keep the hub in step; only a new one gets a confirmation Push, sent
 * without waiting for it.
 */
export function writeSubscription(method: SubscriptionMethod, json: unknown, store: PushSubscriptionsPart, push: PushApi): void {
  if (method === "POST") {
    const subscription = parse(subscribeBody, json);
    if (store.pushSubscriptions.add(subscription)) void push.pusher.sendTo(subscription, PUSH_ON_MESSAGE);
    return;
  }
  store.pushSubscriptions.remove(parse(unsubscribeBody, json).endpoint);
}

function parse<T>(schema: z.ZodType<T>, json: unknown): T {
  const result = schema.safeParse(json);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const field = issue?.path.join(".");
  throw new ParamError(field ? `${field} ${issue?.message}` : `the body ${issue?.message}`);
}
