import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createPusher } from "../src/push/pusher.js";
import { generateVAPIDKeys } from "web-push";
import { openStore, type Store } from "../src/store/store.js";
import { FakePushService, fakeDevice } from "./push-helper.js";

const MESSAGE = { title: "Codex · Manaʻo / 1", body: "blocked", tag: "herdr:local/t1" };

describe("Pusher against a fake push service", () => {
  let service: FakePushService;
  let store: Store;
  let log: string[];
  const keys = generateVAPIDKeys();

  beforeEach(async () => {
    service = await new FakePushService().listen();
    store = openStore(":memory:", { now: () => new Date("2026-11-28T10:00:00Z") });
    log = [];
  });
  afterEach(async () => {
    store.close();
    await service.close();
  });

  const pusher = (timeoutMs?: number) => createPusher({ store, keys, log: (line) => log.push(line), timeoutMs });

  it("sends every subscribed device the message, encrypted so only that device reads it", async () => {
    // #given
    const phone = fakeDevice(service.endpoint("/phone"));
    const laptop = fakeDevice(service.endpoint("/laptop"));
    store.pushSubscriptions.add(phone.subscription);
    store.pushSubscriptions.add(laptop.subscription);

    // #when
    await pusher().send(MESSAGE);

    // #then
    const byPath = new Map(service.received.map((push) => [push.path, push]));
    expect(JSON.parse(phone.decrypt(byPath.get("/phone")?.body ?? Buffer.alloc(0)))).toEqual(MESSAGE);
    expect(JSON.parse(laptop.decrypt(byPath.get("/laptop")?.body ?? Buffer.alloc(0)))).toEqual(MESSAGE);
  });

  it("signs each Push with the hub's VAPID key, high urgency and a time to live", async () => {
    store.pushSubscriptions.add(fakeDevice(service.endpoint("/phone")).subscription);

    await pusher().send(MESSAGE);

    const [push] = service.received;
    expect(push?.headers.authorization).toMatch(new RegExp(`^vapid t=[\\w-]+\\.[\\w-]+\\.[\\w-]+, k=${keys.publicKey}$`));
    expect(push?.headers).toMatchObject({ "content-encoding": "aes128gcm", urgency: "high", ttl: "14400" });
  });

  it("sends to one device only with sendTo", async () => {
    const phone = fakeDevice(service.endpoint("/phone"));
    store.pushSubscriptions.add(phone.subscription);
    store.pushSubscriptions.add(fakeDevice(service.endpoint("/laptop")).subscription);

    await pusher().sendTo(phone.subscription, MESSAGE);

    expect(service.received.map((push) => push.path)).toEqual(["/phone"]);
  });

  it.each([404, 410])("removes a subscription its push service answers %i for, naming only the service's origin", async (status) => {
    const gone = fakeDevice(service.endpoint("/gone"));
    store.pushSubscriptions.add(gone.subscription);
    store.pushSubscriptions.add(fakeDevice(service.endpoint("/phone")).subscription);
    service.statuses.set("/gone", status);

    await pusher().send(MESSAGE);

    expect(store.pushSubscriptions.list().map((s) => s.endpoint)).toEqual([service.endpoint("/phone")]);
    expect(log).toEqual([`manao: removed a push subscription at ${new URL(service.endpoint("/")).origin}; its push service says it is gone (${status})`]);
  });

  it("keeps a subscription its push service fails on, logging the status", async () => {
    store.pushSubscriptions.add(fakeDevice(service.endpoint("/phone")).subscription);
    service.statuses.set("/phone", 500);

    await pusher().send(MESSAGE);

    expect(store.pushSubscriptions.list()).toHaveLength(1);
    expect(log).toEqual([`manao: a Push to ${new URL(service.endpoint("/")).origin} was refused (500)`]);
  });

  it("logs an unreachable push service instead of throwing, keeping the subscription", async () => {
    const endpoint = service.endpoint("/phone");
    await service.close();
    store.pushSubscriptions.add(fakeDevice(endpoint).subscription);

    await expect(pusher(1000).send(MESSAGE)).resolves.toBeUndefined();

    expect(store.pushSubscriptions.list()).toHaveLength(1);
    expect(log).toEqual([expect.stringMatching(/^manao: a Push to http:\/\/127\.0\.0\.1:\d+ failed \(/)]);
    service = await new FakePushService().listen();
  });

  it("sends nothing when no device is subscribed", async () => {
    await pusher().send(MESSAGE);

    expect(service.received).toEqual([]);
  });
});
