import { render, screen, waitFor } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { browserPushDevice, type DeviceSubscription, type PushDevice } from "../src/push.js";
import { PushToggle } from "../src/widgets/push-toggle.js";
import { resetBrowser } from "./fake-hub.js";

// 65 bytes, as a P-256 public key is; only its bytes matter here.
const KEY_BYTES = Uint8Array.from({ length: 65 }, (_, i) => i);
const PUBLIC_KEY = btoa(String.fromCharCode(...KEY_BYTES)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const ENDPOINT = "https://push.example/phone";

/** The hub's push routes behind `fetch`: the key (or 404 when push is off) and the subscription writes. */
function hubPush({ keyStatus = 200, writeStatus = 201 } = {}) {
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === "/api/push/key") {
      return keyStatus === 200
        ? new Response(JSON.stringify({ now: "2026-11-28T10:00:00.000Z", publicKey: PUBLIC_KEY }))
        : new Response(JSON.stringify({ error: "No such path" }), { status: keyStatus });
    }
    const status = init?.method === "DELETE" && writeStatus === 201 ? 200 : writeStatus;
    return new Response(JSON.stringify({ now: "2026-11-28T10:00:00.000Z" }), { status });
  });
  vi.stubGlobal("fetch", fetch);
  const writes = () =>
    fetch.mock.calls.filter(([, init]) => init?.method).map(([input, init]) => [init?.method, String(input), JSON.parse(String(init?.body))]);
  return { fetch, writes };
}

function subscription(key: Uint8Array = KEY_BYTES) {
  const json = { endpoint: ENDPOINT, expirationTime: null, keys: { p256dh: "p", auth: "a" } };
  return {
    endpoint: ENDPOINT,
    options: { applicationServerKey: key.slice().buffer },
    toJSON: () => json,
    unsubscribe: vi.fn(async () => true),
  } satisfies DeviceSubscription;
}

function device({ current = null as DeviceSubscription | null, permission = "default" as NotificationPermission, refuse = false } = {}) {
  const state = { current, permission };
  const fake = {
    permission: () => state.permission,
    subscription: vi.fn(async () => state.current),
    subscribe: vi.fn(async (key: Uint8Array) => {
      if (refuse) {
        state.permission = "denied";
        throw new DOMException("Registration failed - permission denied", "NotAllowedError");
      }
      state.current = subscription(key);
      return state.current;
    }),
  } satisfies PushDevice;
  return { fake, state };
}

const button = (name: RegExp) => screen.findByRole("button", { name });

describe("Dashboard: notifications toggle", () => {
  afterEach(resetBrowser);

  it("offers to turn notifications on for a device that is not subscribed", async () => {
    // #given
    hubPush();

    // #when
    render(<PushToggle device={device().fake} />);

    // #then
    expect(await button(/turn on notifications/i)).toBeTruthy();
    expect(screen.getByText("Notifications are off for this device.")).toBeTruthy();
  });

  it("subscribes with the hub's key and registers the subscription with the hub", async () => {
    const hub = hubPush();
    const { fake } = device();
    render(<PushToggle device={fake} />);

    (await button(/turn on notifications/i)).click();

    expect(await button(/turn off notifications/i)).toBeTruthy();
    expect(fake.subscribe).toHaveBeenCalledWith(KEY_BYTES);
    expect(hub.writes()).toEqual([["POST", "/api/push/subscription", subscription().toJSON()]]);
  });

  it("says notifications are blocked when the user refuses permission, with no button", async () => {
    hubPush();
    render(<PushToggle device={device({ refuse: true }).fake} />);

    (await button(/turn on notifications/i)).click();

    expect(await screen.findByText(/Notifications are blocked for this site/)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("says so and stays off when the hub refuses the subscription, unsubscribing again", async () => {
    hubPush({ writeStatus: 500 });
    const { fake, state } = device();
    render(<PushToggle device={fake} />);

    (await button(/turn on notifications/i)).click();

    expect(await screen.findByText("The hub answered 500")).toBeTruthy();
    expect(await button(/turn on notifications/i)).toBeTruthy();
    expect(state.current?.unsubscribe).toHaveBeenCalled();
  });

  it("shows a subscribed device as on, registering it again so the hub stays in step", async () => {
    const hub = hubPush();
    render(<PushToggle device={device({ current: subscription(), permission: "granted" }).fake} />);

    expect(await button(/turn off notifications/i)).toBeTruthy();
    expect(hub.writes()).toEqual([["POST", "/api/push/subscription", subscription().toJSON()]]);
  });

  it("tells the hub, then unsubscribes, when turned off", async () => {
    const hub = hubPush();
    const current = subscription();
    render(<PushToggle device={device({ current, permission: "granted" }).fake} />);

    (await button(/turn off notifications/i)).click();

    expect(await button(/turn on notifications/i)).toBeTruthy();
    expect(hub.writes().at(-1)).toEqual(["DELETE", "/api/push/subscription", { endpoint: ENDPOINT }]);
    expect(current.unsubscribe).toHaveBeenCalled();
  });

  it("unsubscribes when turned off even if the hub cannot be told, saying so", async () => {
    const hub = hubPush();
    const current = subscription();
    render(<PushToggle device={device({ current, permission: "granted" }).fake} />);
    await button(/turn off notifications/i);
    hub.fetch.mockImplementation(async () => new Response("{}", { status: 503 }));

    (await button(/turn off notifications/i)).click();

    expect(await screen.findByText("The hub answered 503")).toBeTruthy();
    expect(current.unsubscribe).toHaveBeenCalled();
    expect(await button(/turn on notifications/i)).toBeTruthy();
  });

  it("drops a subscription made with keys the hub no longer has, and shows notifications off", async () => {
    hubPush();
    const stale = subscription(new Uint8Array(65));
    render(<PushToggle device={device({ current: stale, permission: "granted" }).fake} />);

    expect(await button(/turn on notifications/i)).toBeTruthy();
    expect(stale.unsubscribe).toHaveBeenCalled();
  });

  it("shows nothing when push is off on the hub", async () => {
    const hub = hubPush({ keyStatus: 404 });
    const { container } = render(<PushToggle device={device().fake} />);

    await waitFor(() => expect(hub.fetch).toHaveBeenCalled());
    expect(container.innerHTML).toBe("");
  });

  it("shows nothing and asks the hub nothing when the browser has no Push", () => {
    const hub = hubPush();
    const { container } = render(<PushToggle device={null} />);

    expect(container.innerHTML).toBe("");
    expect(hub.fetch).not.toHaveBeenCalled();
  });
});

describe("Dashboard: this browser's Push", () => {
  const serviceWorker = { ready: new Promise<never>(() => {}) };

  it.each([
    ["no service worker", {}, { PushManager: {}, Notification: {} }],
    ["no PushManager", { serviceWorker }, { Notification: {} }],
    ["no notifications", { serviceWorker }, { PushManager: {} }],
  ])("is null with %s", (_name, host, scope) => {
    expect(browserPushDevice(host, scope)).toBeNull();
  });

  it("is there with a service worker, PushManager and notifications", () => {
    expect(browserPushDevice({ serviceWorker }, { PushManager: {}, Notification: {} })).not.toBeNull();
  });
});
