import { describe, expect, it } from "vitest";
import { checkOutages, type Outage } from "../src/push/outage.js";

const T0 = new Date("2026-11-28T10:00:00.000Z");
const at = (ms: number) => new Date(T0.getTime() + ms);
const MINUTE = 60_000;
const SOURCE = "google-calendar:primary";

/** Checks `source`'s Health at each step from T0, returning every Source due along the way. */
function run(steps: readonly [ms: number, healthy: boolean][]): string[] {
  let outages: ReadonlyMap<string, Outage> = new Map();
  const due: string[] = [];
  for (const [ms, healthy] of steps) {
    const result = checkOutages(outages, [{ source: SOURCE, healthy }], at(ms));
    outages = result.outages;
    due.push(...result.due);
  }
  return due;
}

const unhealthyFor = (minutes: number, from = 0) =>
  Array.from({ length: minutes + 1 }, (_, i) => [from + i * MINUTE, false] as [number, boolean]);

describe("checkOutages", () => {
  it("pushes nothing for a 14-minute outage", () => {
    expect(run([...unhealthyFor(14), [15 * MINUTE, true]])).toEqual([]);
  });

  it("pushes once at 15 minutes", () => {
    expect(run(unhealthyFor(15))).toEqual([SOURCE]);
  });

  it("pushes nothing more while still Unhealthy an hour later", () => {
    expect(run(unhealthyFor(75))).toEqual([SOURCE]);
  });

  it("pushes again once it recovered and failed again for 15 minutes", () => {
    const steps = [...unhealthyFor(15), [16 * MINUTE, true] as [number, boolean], ...unhealthyFor(15, 17 * MINUTE)];

    expect(run(steps)).toEqual([SOURCE, SOURCE]);
  });

  it("pushes nothing for 15-second blips that recover each time, over an hour", () => {
    const steps = Array.from({ length: 240 }, (_, i) => [i * 15_000, i % 2 === 1] as [number, boolean]);

    expect(run(steps)).toEqual([]);
  });

  it("forgets a Source no longer listed, so it starts a new outage if it returns", () => {
    // #given
    const first = checkOutages(new Map(), [{ source: SOURCE, healthy: false }], T0);

    // #when
    const removed = checkOutages(first.outages, [], at(10 * MINUTE));
    const back = checkOutages(removed.outages, [{ source: SOURCE, healthy: false }], at(16 * MINUTE));

    // #then
    expect([removed.outages.size, back.due]).toEqual([0, []]);
  });

  it("times each Source's outage on its own", () => {
    const first = checkOutages(new Map(), [{ source: "a", healthy: false }], T0);

    const later = checkOutages(first.outages, [{ source: "a", healthy: false }, { source: "b", healthy: false }], at(15 * MINUTE));

    expect(later.due).toEqual(["a"]);
  });
});
