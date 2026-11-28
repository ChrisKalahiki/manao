import { useEffect, useState } from "preact/hooks";

/** A device's push subscription; the browser's `PushSubscription` fits it. */
export interface DeviceSubscription {
  readonly endpoint: string;
  readonly options: { readonly applicationServerKey: ArrayBuffer | null };
  toJSON(): unknown;
  unsubscribe(): Promise<boolean>;
}

/** The browser's Push surface: notification permission and the service worker's push subscription. */
export interface PushDevice {
  permission(): NotificationPermission;
  subscription(): Promise<DeviceSubscription | null>;
  /** Asks for permission if not yet given, then subscribes with the hub's key. */
  subscribe(applicationServerKey: Uint8Array<ArrayBuffer>): Promise<DeviceSubscription>;
}

interface PushHost {
  serviceWorker?: { ready: Promise<{ pushManager: PushManager }> };
}

/**
 * This browser's Push, or null when it has none (no service worker, Push or
 * notifications, as in Vite's dev server's browsers without HTTPS).
 */
export function browserPushDevice(host: PushHost = navigator, scope: object = globalThis): PushDevice | null {
  const serviceWorker = host.serviceWorker;
  if (!serviceWorker || !("PushManager" in scope) || !("Notification" in scope)) return null;
  // `ready` waits for the worker, which only the built dashboard registers.
  const manager = () => serviceWorker.ready.then((registration) => registration.pushManager);
  return {
    permission: () => Notification.permission,
    subscription: () => manager().then((pushManager) => pushManager.getSubscription()),
    subscribe: (applicationServerKey) =>
      manager().then((pushManager) => pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })),
  };
}

/**
 * `hidden`: no Push here, or `push` is off on the hub; `blocked`: the user
 * refused notifications in the browser; `busy` while turning on or off.
 */
export type PushState = "hidden" | "off" | "on" | "busy" | "blocked";

export interface PushToggle {
  state: PushState;
  /** Why the last turn on or off failed; null once one succeeds. */
  error: string | null;
  turnOn(): void;
  turnOff(): void;
}

const KEY_PATH = "/api/push/key";
const SUBSCRIPTION_PATH = "/api/push/subscription";

/**
 * Push for this device: whether it is on, and turning it on (subscribe, then
 * register with the hub) or off (tell the hub, then unsubscribe). On load a
 * device that is on registers again, which keeps the hub in step after its
 * store was replaced and sends no second confirmation.
 */
export function usePush(device: PushDevice | null): PushToggle {
  const [state, setState] = useState<PushState>("hidden");
  const [key, setKey] = useState<Uint8Array<ArrayBuffer> | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!device) return;
    let cancelled = false;
    (async () => {
      const publicKey = await readKey();
      if (cancelled || publicKey === null) return;
      const applicationServerKey = fromBase64url(publicKey);
      setKey(applicationServerKey);
      const subscription = await device.subscription();
      if (cancelled) return;
      if (subscription && sameKey(subscription.options.applicationServerKey, applicationServerKey)) {
        await sendSubscription("POST", subscription.toJSON());
        if (!cancelled) setState("on");
        return;
      }
      // Subscribed with keys the hub no longer has: no Push would ever arrive.
      if (subscription) await subscription.unsubscribe();
      if (!cancelled) setState(device.permission() === "denied" ? "blocked" : "off");
    })().catch((err: unknown) => {
      if (!cancelled) setError(message(err));
    });
    return () => {
      cancelled = true;
    };
  }, [device]);

  const turnOn = () => {
    if (!device || !key) return;
    setState("busy");
    (async () => {
      let subscription: DeviceSubscription;
      try {
        subscription = await device.subscribe(key);
      } catch (err) {
        if (device.permission() === "denied") {
          setState("blocked");
          return;
        }
        throw err;
      }
      try {
        await sendSubscription("POST", subscription.toJSON());
      } catch (err) {
        await subscription.unsubscribe();
        throw err;
      }
      setError(null);
      setState("on");
    })().catch((err: unknown) => {
      setError(message(err));
      setState("off");
    });
  };

  const turnOff = () => {
    if (!device) return;
    setState("busy");
    (async () => {
      const subscription = await device.subscription();
      if (subscription) {
        // Unsubscribed even if the hub cannot be told: its push service then says the subscription is gone, and the hub drops it.
        const told = sendSubscription("DELETE", { endpoint: subscription.endpoint }).then(
          () => null,
          (err: unknown) => message(err),
        );
        await subscription.unsubscribe();
        setError(await told);
      }
      setState("off");
    })().catch((err: unknown) => {
      setError(message(err));
      setState("on");
    });
  };

  return { state, error, turnOn, turnOff };
}

/** The hub's public key, or null when `push` is off there (404). */
async function readKey(): Promise<string | null> {
  const res = await fetch(KEY_PATH, { headers: { accept: "application/json" } });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`${KEY_PATH} answered ${res.status}`);
  const body: unknown = await res.json();
  if (typeof body !== "object" || body === null || !("publicKey" in body) || typeof body.publicKey !== "string") {
    throw new Error(`${KEY_PATH} sent no key`);
  }
  return body.publicKey;
}

async function sendSubscription(method: "POST" | "DELETE", body: unknown): Promise<void> {
  const res = await fetch(SUBSCRIPTION_PATH, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`The hub answered ${res.status}`);
}

function fromBase64url(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function sameKey(a: ArrayBuffer | null, b: Uint8Array): boolean {
  if (!a || a.byteLength !== b.length) return false;
  const bytes = new Uint8Array(a);
  return bytes.every((byte, i) => byte === b[i]);
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
