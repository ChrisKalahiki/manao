import { describe, expect, it } from "vitest";
import type { HubItem } from "../src/core/types.js";
import {
  ATTENTION_TAG,
  attentionLine,
  attentionPush,
  attentionRises,
  inQuietHours,
  itemKey,
  type PushedItem,
  quietHoursEnd,
  sourceLine,
} from "../src/push/attention.js";

const local = (hour: number, minute = 0, day = 28) => new Date(2026, 10, day, hour, minute);
const NOW = local(9, 50);

const agent = (id: string, status: string, over: Partial<PushedItem> = {}): PushedItem => ({
  source: "herdr:local",
  type: "agent",
  id,
  title: `Manaʻo / 1: codex`,
  status,
  attention: status === "needs_attention" || status === "finished",
  updatedAt: NOW.toISOString(),
  data: { where: "Manaʻo / 1", agentKind: "codex", name: null, statusLabel: null },
  sourceOk: true,
  ...over,
});

const standup: PushedItem = {
  source: "google-calendar:primary",
  type: "appointment",
  id: "primary:standup",
  title: "Standup",
  status: "upcoming",
  attention: true,
  updatedAt: NOW.toISOString(),
  data: { allDay: false, start: local(10).toISOString(), end: local(10, 15).toISOString(), eventType: "default" },
  sourceOk: true,
};

const keys = (items: readonly HubItem[]) => new Set(items.map(itemKey));

describe("attentionRises", () => {
  it("is a rise when an Item goes from no Attention to Attention", () => {
    const { rises } = attentionRises(new Set(), [agent("t1", "needs_attention"), agent("t2", "running")]);

    expect(rises.map((item) => item.id)).toEqual(["t1"]);
  });

  it("is no rise while an Item still raises Attention", () => {
    const blocked = agent("t1", "needs_attention");

    expect(attentionRises(keys([blocked]), [blocked]).rises).toEqual([]);
  });

  it("is a rise again once Attention cleared and is raised again", () => {
    const first = attentionRises(new Set(), [agent("t1", "needs_attention")]);
    const cleared = attentionRises(first.raised, [agent("t1", "running")]);

    const again = attentionRises(cleared.raised, [agent("t1", "finished")]);

    expect(cleared.rises).toEqual([]);
    expect(again.rises.map((item) => item.id)).toEqual(["t1"]);
  });

  it("is a rise when an Item that left the set comes back raising Attention", () => {
    const gone = attentionRises(keys([agent("t1", "needs_attention")]), []);

    expect(attentionRises(gone.raised, [agent("t1", "needs_attention")]).rises).toHaveLength(1);
  });

  it("tells Items apart by Source, type and id", () => {
    const other = agent("t1", "needs_attention", { source: "herdr:other" });

    expect(attentionRises(keys([agent("t1", "needs_attention")]), [other]).rises).toEqual([other]);
  });
});

describe("attentionPush", () => {
  it("names one Item, tagged with that Item", () => {
    expect(attentionPush([agent("t1", "needs_attention")], NOW)).toEqual({
      title: "Needs you",
      body: "codex · Manaʻo / 1: blocked",
      tag: "manao:item:herdr:local:agent:t1",
    });
  });

  it("counts several and names each", () => {
    const push = attentionPush([agent("t1", "finished"), standup], NOW);

    expect(push).toEqual({ title: "2 things need you", body: "codex · Manaʻo / 1: finished\nStandup: starts 10:00", tag: ATTENTION_TAG });
  });

  it("names one broken Source, tagged with that Source", () => {
    const push = attentionPush([], NOW, [{ source: "google-calendar:primary", error: "not connected: run `manao auth google`" }]);

    expect(push).toEqual({
      title: "Needs you",
      body: "Google Calendar is not working: not connected: run `manao auth google`",
      tag: "manao:source:google-calendar:primary",
    });
  });

  it("counts Items and Sources together, Items first", () => {
    const push = attentionPush([agent("t1", "finished")], NOW, [{ source: "herdr:local", error: null }]);

    expect(push).toEqual({ title: "2 things need you", body: "codex · Manaʻo / 1: finished\nHerdr is not working: it stopped reporting", tag: ATTENTION_TAG });
  });

  it("names at most three, then how many more", () => {
    const push = attentionPush(["t1", "t2", "t3", "t4", "t5"].map((id) => agent(id, "finished")), NOW);

    expect(push.title).toBe("5 things need you");
    expect(push.body.split("\n")).toEqual([...Array(3).fill("codex · Manaʻo / 1: finished"), "and 2 more"]);
  });
});

describe("attentionLine", () => {
  it.each([
    ["a blocked agent", agent("t1", "needs_attention"), "codex · Manaʻo / 1: blocked"],
    ["an agent reporting an error", agent("t1", "needs_attention", { data: { where: "Manaʻo / 1", agentKind: "codex", name: null, statusLabel: "error" } }), "codex · Manaʻo / 1: error"],
    ["an agent outside the app", agent("t1", "finished", { data: { where: null, agentKind: null, name: "build", statusLabel: null } }), "build: finished"],
    ["an Appointment about to start", standup, "Standup: starts 10:00"],
    ["an Item of another type", { ...standup, type: "todo", title: "Send the draft", status: "open" }, "Send the draft: open"],
    ["an agent whose data is not in shape", agent("t1", "finished", { title: "Manaʻo / 1: codex", data: null }), "Manaʻo / 1: codex: finished"],
  ])("describes %s", (_name, item, line) => {
    expect(attentionLine(item, NOW)).toBe(line);
  });

  it("says an ongoing Appointment is on now", () => {
    expect(attentionLine(standup, local(10, 5))).toBe("Standup: now");
  });

  it("marks a Stale Item as last known", () => {
    expect(attentionLine(agent("t1", "needs_attention", { sourceOk: false }), NOW)).toBe("codex · Manaʻo / 1: blocked (last known)");
  });
});

describe("sourceLine", () => {
  it.each([
    ["brain-dump:todos", "Brain-Dump"],
    ["google-health:primary", "Google Health"],
    ["paper-bot:picks", "paper-bot"],
    ["github:me", "github:me"],
    ["plain", "plain"],
  ])("names %s as %s", (source, name) => {
    expect(sourceLine({ source, error: "x" })).toBe(`${name} is not working: x`);
  });
});

describe("quiet hours", () => {
  const overnight = { start: "22:00", end: "08:00" };
  const midday = { start: "12:00", end: "13:30" };

  it.each([
    [local(21, 59), false],
    [local(22, 0), true],
    [local(23, 59), true],
    [local(0, 0), true],
    [local(7, 59), true],
    [local(8, 0), false],
  ])("wraps past midnight: %s is quiet: %s", (now, quiet) => {
    expect(inQuietHours(now, overnight)).toBe(quiet);
  });

  it.each([
    [local(11, 59), false],
    [local(12, 0), true],
    [local(13, 29), true],
    [local(13, 30), false],
  ])("within a day: %s is quiet: %s", (now, quiet) => {
    expect(inQuietHours(now, midday)).toBe(quiet);
  });

  it("ends the next morning when it is late evening", () => {
    expect(quietHoursEnd(local(23, 0), overnight)).toEqual(local(8, 0, 29));
  });

  it("ends the same morning after midnight", () => {
    expect(quietHoursEnd(local(3, 15), overnight)).toEqual(local(8, 0));
  });
});
