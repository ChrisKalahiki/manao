import { generateRequestDetails } from "web-push";
import { errorMessage } from "../error-message.js";
import type { PushSubscriptionKeys, PushSubscriptionsPart } from "../store/push-subscriptions.js";
import type { PushKeys } from "./keys.js";

/** What the service worker shows; a later Push with the same `tag` replaces the notification. */
export interface PushMessage {
  title: string;
  body: string;
  tag: string;
}

export interface PusherOptions {
  store: PushSubscriptionsPart;
  keys: PushKeys;
  log: (line: string) => void;
  /** Per push service request. Default 10 seconds. */
  timeoutMs?: number;
}

/** Sends Pushes to the stored subscriptions. Never throws: a failed Push is logged and the caller carries on. */
export interface Pusher {
  /** The hub's VAPID public key, which a device subscribes with. */
  readonly publicKey: string;
  /** To every stored subscription, at once. */
  send(message: PushMessage): Promise<void>;
  /** To one device, such as the one that just turned Push on. */
  sendTo(subscription: PushSubscriptionKeys, message: PushMessage): Promise<void>;
}

/** Push services require a contact; this one names no person, since the config is shareable. */
const VAPID_SUBJECT = "mailto:manao@localhost";
/** A Push about what needs the user is noise once hours old, so the push service drops it rather than deliver it late. */
const TTL_SECONDS = 4 * 60 * 60;
const DEFAULT_TIMEOUT_MS = 10_000;

export function createPusher(opts: PusherOptions): Pusher {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const vapidDetails = { subject: VAPID_SUBJECT, ...opts.keys };

  const sendTo = async (subscription: PushSubscriptionKeys, message: PushMessage) => {
    // The endpoint is a capability URL, so only its origin is logged.
    const service = originOf(subscription.endpoint);
    try {
      const details = generateRequestDetails(subscription, JSON.stringify(message), {
        vapidDetails,
        TTL: TTL_SECONDS,
        // Android holds normal-urgency Pushes while the phone dozes.
        urgency: "high",
      });
      const headers = Object.fromEntries(
        Object.entries(details.headers).flatMap(([name, value]) => (name.toLowerCase() === "content-length" ? [] : [[name, String(value)]])),
      );
      const response = await fetch(details.endpoint, {
        method: details.method,
        headers,
        body: details.body === null ? null : new Uint8Array(details.body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      await response.body?.cancel();
      if (response.ok) return;
      if (response.status === 404 || response.status === 410) {
        opts.store.pushSubscriptions.remove(subscription.endpoint);
        opts.log(`manao: removed a push subscription at ${service}; its push service says it is gone (${response.status})`);
        return;
      }
      opts.log(`manao: a Push to ${service} was refused (${response.status})`);
    } catch (error) {
      // fetch says only "fetch failed"; the network's reason is its cause.
      const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
      opts.log(`manao: a Push to ${service} failed (${errorMessage(cause)})`);
    }
  };

  return {
    publicKey: opts.keys.publicKey,
    send: async (message) => {
      await Promise.all(opts.store.pushSubscriptions.list().map((subscription) => sendTo(subscription, message)));
    },
    sendTo,
  };
}

function originOf(endpoint: string): string {
  try {
    return new URL(endpoint).origin;
  } catch {
    return "(an unreadable endpoint)";
  }
}
