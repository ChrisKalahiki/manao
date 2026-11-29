import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HubItem } from "../src/core/types.js";
import type { PushMessage, Pusher } from "../src/push/pusher.js";
import { createNotifier, type Notifier } from "../src/push/notifier.js";
import { openStore, type Store } from "../src/store/store.js";

const SOURCE = "herdr:local";
const local = (hour: number, minute = 0, day = 28) => new Date(2026, 10, day, hour, minute);
const QUIET = { start: "22:00", end: "08:00" };
const MINUTE = 60_000;

const agent = (id: string, status: "running" | "needs_attention" | "finished"): HubItem => ({
  source: SOURCE,
  type: "agent",
  id,
  title: id,
  status,
  attention: status !== "running",
  updatedAt: "2026-11-28T00:00:00.000Z",
  data: { where: null, agentKind: null, name: id, statusLabel: null },
});

describe("Notifier", () => {
  let clock: Date;
  let store: Store;
  let sent: PushMessage[];
  let notifier: Notifier;
  let log: string[];

  const pusher: Pusher = {
    publicKey: "key",
    send: async (message) => {
      sent.push(message);
    },
    sendTo: async () => {},
  };

  const start = (stored: readonly HubItem[] = []) => {
    notifier = createNotifier({ pusher, items: store.items, health: store.health, quietHours: QUIET, now: () => clock, log: (line) => log.push(line) }, stored);
  };
  /** Writes one Source's agents as the hub's sink does: the store, then the notifier. */
  const write = (...items: HubItem[]) => {
    store.replaceItems(SOURCE, "agent", items);
    notifier.written(SOURCE, "agent", items);
  };
  /** Moves the hub's clock and the timers together, a minute at most at a time, so each Health check sees its own time. */
  const wait = async (ms: number) => {
    for (let left = ms; left > 0; left -= MINUTE) {
      const step = Math.min(left, MINUTE);
      clock = new Date(clock.getTime() + step);
      await vi.advanceTimersByTimeAsync(step);
    }
  };
  const failing = (source: string, error: string) => store.reportHealth(source, { ok: false, at: clock.toISOString(), error, staleAfterMs: 86_400_000 });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    clock = local(10);
    store = openStore(":memory:", { now: () => clock });
    store.reportHealth(SOURCE, { ok: true, at: clock.toISOString(), staleAfterMs: 86_400_000 });
    sent = [];
    log = [];
  });
  afterEach(async () => {
    await notifier.stop();
    store.close();
    vi.useRealTimers();
  });

  it("sends one Push 30 seconds after a rise", async () => {
    // #given
    start();

    // #when
    write(agent("t1", "needs_attention"));
    await wait(29_999);
    const early = sent.length;
    await wait(1);

    // #then
    expect([early, sent]).toEqual([0, [{ title: "Needs you", body: "t1: blocked", tag: "manao:item:herdr:local:agent:t1" }]]);
  });

  it("gathers several rises within 30 seconds into one Push", async () => {
    start();

    write(agent("t1", "needs_attention"));
    await wait(10_000);
    write(agent("t1", "needs_attention"), agent("t2", "finished"));
    await wait(20_000);

    expect(sent).toEqual([{ title: "2 things need you", body: "t1: blocked\nt2: finished", tag: "manao:attention" }]);
  });

  it("sends nothing for an Item still raising Attention on the next write", async () => {
    start();
    write(agent("t1", "needs_attention"));
    await wait(30_000);

    write(agent("t1", "needs_attention"));
    await wait(30_000);

    expect(sent).toHaveLength(1);
  });

  it("sends nothing for Attention the store already held at startup", async () => {
    store.replaceItems(SOURCE, "agent", [agent("t1", "needs_attention")]);
    start(store.items.list());

    write(agent("t1", "needs_attention"));
    await wait(30_000);

    expect(sent).toEqual([]);
  });

  it("sends again once Attention cleared and rose again", async () => {
    start();
    write(agent("t1", "needs_attention"));
    await wait(30_000);

    write(agent("t1", "running"));
    write(agent("t1", "finished"));
    await wait(30_000);

    expect(sent.map((push) => push.body)).toEqual(["t1: blocked", "t1: finished"]);
  });

  it("sends nothing for a rise whose Attention cleared before the batch went out", async () => {
    start();

    write(agent("t1", "needs_attention"));
    await wait(5_000);
    write(agent("t1", "running"));
    await wait(25_000);

    expect(sent).toEqual([]);
  });

  describe("quiet hours", () => {
    it("holds rises inside them and sends one summary at their end", async () => {
      clock = local(23);
      start();

      write(agent("t1", "needs_attention"));
      await wait(30_000);
      write(agent("t1", "needs_attention"), agent("t2", "finished"));
      const during = sent.length;
      await wait(local(8, 0, 29).getTime() - clock.getTime());

      expect([during, sent]).toEqual([0, [{ title: "2 things need you", body: "t1: blocked\nt2: finished", tag: "manao:attention" }]]);
    });

    it("summarises only the Items still raising Attention at their end", async () => {
      clock = local(23);
      start();
      write(agent("t1", "needs_attention"), agent("t2", "finished"));
      await wait(60_000);

      write(agent("t1", "running"), agent("t2", "finished"));
      await wait(local(8, 0, 29).getTime() - clock.getTime());

      expect(sent.map((push) => push.body)).toEqual(["t2: finished"]);
    });

    it("sends nothing at their end when every held Item cleared", async () => {
      clock = local(23);
      start();
      write(agent("t1", "needs_attention"));
      await wait(60_000);

      write(agent("t1", "running"));
      await wait(local(8, 0, 29).getTime() - clock.getTime());

      expect(sent).toEqual([]);
    });
  });

  describe("Unhealthy Sources", () => {
    it("sends one Push naming a Source Unhealthy for 15 minutes, with its error", async () => {
      // #given
      failing("google-calendar:primary", "not connected: run `manao auth google`");
      start();

      // #when
      await wait(14 * MINUTE);
      const early = sent.length;
      await wait(MINUTE + 30_000);

      // #then
      expect([early, sent]).toEqual([
        0,
        [{ title: "Needs you", body: "Google Calendar is not working: not connected: run `manao auth google`", tag: "manao:source:google-calendar:primary" }],
      ]);
    });

    it("sends nothing more while it stays Unhealthy", async () => {
      failing("google-calendar:primary", "unreachable");
      start();

      await wait(2 * 60 * MINUTE);

      expect(sent).toHaveLength(1);
    });

    it("joins the quiet-hours summary when still Unhealthy at their end", async () => {
      clock = local(23);
      failing("brain-dump:todos", "brain-dump not found");
      start();
      write(agent("t1", "needs_attention"));

      await wait(local(8, 0, 29).getTime() - clock.getTime() + 30_000);

      expect(sent).toEqual([{ title: "2 things need you", body: "t1: blocked\nBrain-Dump is not working: brain-dump not found", tag: "manao:attention" }]);
    });

    it("is left out of the summary when it recovered before their end", async () => {
      clock = local(23);
      failing("brain-dump:todos", "brain-dump not found");
      start();
      await wait(60 * MINUTE);

      store.reportHealth("brain-dump:todos", { ok: true, at: clock.toISOString(), staleAfterMs: 86_400_000 });
      await wait(local(8, 0, 29).getTime() - clock.getTime() + 30_000);

      expect(sent).toEqual([]);
    });
  });

  it("never throws into the write when reading the store fails, and logs it", async () => {
    start();
    write(agent("t1", "needs_attention"));
    store.close();

    await wait(30_000);

    expect(log).toEqual([expect.stringMatching(/^manao: could not send a Push about what needs you \(/)]);
    store = openStore(":memory:", { now: () => clock });
  });
});
