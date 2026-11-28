import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HerdrAdapter } from "../src/herdr/adapter.js";
import { HerdrClient } from "../src/herdr/client.js";
import { type Hub, startHub } from "../src/hub/hub.js";
import { FakeHerdrCore, terminal } from "./helpers.js";
import { type FakeDevice, FakePushService, fakeDevice } from "./push-helper.js";

const BATCH_MS = 20;
const settle = () => new Promise((resolve) => setTimeout(resolve, BATCH_MS * 10));

describe("hub: a Push when Attention rises", () => {
  let dir: string;
  let core: FakeHerdrCore;
  let service: FakePushService;
  let phone: FakeDevice;
  let hub: Hub | undefined;
  let adapter: HerdrAdapter;
  let log: string[];

  beforeEach(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), "manao-push-attention-"));
    core = await new FakeHerdrCore().listen();
    service = await new FakePushService().listen();
    phone = fakeDevice(service.endpoint("/phone"));
    log = [];
  });
  afterEach(async () => {
    await hub?.stop();
    hub = undefined;
    await core.close();
    await service.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const start = async () => {
    adapter = new HerdrAdapter({ client: new HerdrClient({ socketPath: core.socketPath, timeoutMs: 500 }), intervalMs: 60_000, events: false });
    hub = await startHub({
      dbPath: path.join(dir, "hub.db"),
      adapters: [adapter],
      eventRetentionDays: 30,
      // Never quiet, whenever the suite runs.
      push: { quietHours: { start: "00:00", end: "00:01" } },
      pushKeysFile: path.join(dir, "push-keys.json"),
      pushBatchMs: BATCH_MS,
      log: (line) => log.push(line),
    });
    hub.store.pushSubscriptions.add(phone.subscription);
    return hub;
  };
  const pushes = () => service.received.map((push) => JSON.parse(phone.decrypt(push.body)));

  it("sends one Push naming an agent that goes blocked", async () => {
    // #given
    core.terminals = [terminal({ address: "t1", status: "working", app: "codex" })];
    await start();

    // #when
    core.terminals = [terminal({ address: "t1", status: "blocked", app: "codex" })];
    await adapter.refresh();
    await settle();

    // #then
    expect(pushes()).toEqual([{ title: "Needs you", body: "codex · Manaʻo / 1: blocked", tag: "manao:item:herdr:local:agent:t1" }]);
  });

  it("sends nothing after a restart while the agent is still blocked", async () => {
    core.terminals = [terminal({ address: "t1", status: "blocked", app: "codex" })];
    await start();
    await settle();
    await hub?.stop();
    service.received.length = 0;

    await start();
    await adapter.refresh();
    await settle();

    expect(service.received).toEqual([]);
  });

  it("keeps the Adapter writing when the push service fails", async () => {
    core.terminals = [terminal({ address: "t1", status: "working" })];
    await start();
    service.statuses.set("/phone", 500);
    core.terminals = [terminal({ address: "t1", status: "blocked" })];
    await adapter.refresh();
    await settle();

    core.terminals = [terminal({ address: "t1", status: "done" })];
    await adapter.refresh();

    expect(hub?.store.items.list().map((item) => item.status)).toEqual(["finished"]);
    expect(log).toContainEqual(expect.stringMatching(/^manao: a Push to http:\/\/127\.0\.0\.1:\d+ was refused \(500\)$/));
  });

  it("sends nothing with push off", async () => {
    core.terminals = [terminal({ address: "t1", status: "working" })];
    adapter = new HerdrAdapter({ client: new HerdrClient({ socketPath: core.socketPath, timeoutMs: 500 }), intervalMs: 60_000, events: false });
    hub = await startHub({ dbPath: ":memory:", adapters: [adapter], eventRetentionDays: 30, pushBatchMs: BATCH_MS, log: () => {} });
    hub.store.pushSubscriptions.add(phone.subscription);

    core.terminals = [terminal({ address: "t1", status: "blocked" })];
    await adapter.refresh();
    await settle();

    expect(service.received).toEqual([]);
  });
});
