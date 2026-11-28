import { describe, expect, it } from "vitest";
import { DEFAULT_WORKDAY, type Opening, openings, type PlannedAppointment, type Workday } from "../src/opening.js";

/** 2026-10-21 is a Wednesday, 2026-10-24 a Saturday. */
const local = (day: number, hour: number, minute = 0) => new Date(2026, 9, day, hour, minute);
const meeting = (start: Date, end: Date, extra: Partial<Pick<PlannedAppointment, "eventType" | "response">> = {}): PlannedAppointment => ({
  allDay: false,
  start: start.toISOString(),
  end: end.toISOString(),
  eventType: "default",
  response: "accepted",
  ...extra,
});
const allDay = (start: string, end: string, eventType = "default"): PlannedAppointment => ({
  allDay: true,
  start,
  end,
  eventType,
  response: null,
});
const open = (start: Date, end: Date, focus = false): Opening => ({ start: start.toISOString(), end: end.toISOString(), focus });
const at = (hour: number, minute = 0) => local(21, hour, minute);
const beforeWork = at(7);

describe("Openings", () => {
  it("is the whole Workday when nothing is booked", () => {
    expect(openings([], DEFAULT_WORKDAY, beforeWork)).toEqual([open(at(9), at(18))]);
  });

  it("is the time between meetings", () => {
    const day = [meeting(at(10), at(11)), meeting(at(13), at(14, 30))];

    expect(openings(day, DEFAULT_WORKDAY, beforeWork)).toEqual([
      open(at(9), at(10)),
      open(at(11), at(13)),
      open(at(14, 30), at(18)),
    ]);
  });

  it("closes nothing between back-to-back meetings and merges overlapping ones", () => {
    const day = [meeting(at(10), at(11)), meeting(at(11), at(12)), meeting(at(11, 30), at(13)), meeting(at(12), at(12, 30))];

    expect(openings(day, DEFAULT_WORKDAY, beforeWork)).toEqual([open(at(9), at(10)), open(at(13), at(18))]);
  });

  it("clips meetings running over the Workday's edges", () => {
    const day = [meeting(at(8), at(9, 30)), meeting(at(17), at(19))];

    expect(openings(day, DEFAULT_WORKDAY, beforeWork)).toEqual([open(at(9, 30), at(17))]);
  });

  it("starts at now rounded up to the quarter hour", () => {
    expect(openings([], DEFAULT_WORKDAY, at(13, 47))).toEqual([open(at(14), at(18))]);
    expect(openings([], DEFAULT_WORKDAY, at(13, 45))).toEqual([open(at(13, 45), at(18))]);
  });

  it("starts after the meeting running now", () => {
    expect(openings([meeting(at(13), at(14, 10))], DEFAULT_WORKDAY, at(13, 20))).toEqual([open(at(14, 10), at(18))]);
  });

  it("leaves out stretches shorter than 30 minutes", () => {
    const day = [meeting(at(10), at(11)), meeting(at(11, 25), at(12))];

    expect(openings(day, DEFAULT_WORKDAY, at(9, 40))).toEqual([open(at(12), at(18))]);
  });

  it("has none once the Workday is over, or too little of it is left", () => {
    expect(openings([], DEFAULT_WORKDAY, at(18))).toEqual([]);
    expect(openings([], DEFAULT_WORKDAY, at(17, 40))).toEqual([]);
  });

  it("has none on a day outside the Workday's days", () => {
    expect(openings([], DEFAULT_WORKDAY, local(24, 7))).toEqual([]);
  });

  it("follows the configured Workday", () => {
    const workday: Workday = { start: "08:30", end: "12:00", days: ["sat"] };

    expect(openings([], workday, local(24, 7))).toEqual([open(local(24, 8, 30), local(24, 12))]);
    expect(openings([], workday, at(7))).toEqual([]);
  });

  it("counts tentative and the user's own entries as busy, unanswered invitations as free", () => {
    const day = [
      meeting(at(9), at(10), { response: "tentative" }),
      meeting(at(10), at(11), { response: null }),
      meeting(at(11), at(12), { response: "needsAction" }),
    ];

    expect(openings(day, DEFAULT_WORKDAY, beforeWork)).toEqual([open(at(11), at(18))]);
  });

  it("ignores all-day Appointments", () => {
    expect(openings([allDay("2026-10-21", "2026-10-22")], DEFAULT_WORKDAY, beforeWork)).toEqual([open(at(9), at(18))]);
  });

  it("closes the Workday for an out-of-office span, or all of it for an all-day one", () => {
    const afternoonOff = meeting(at(13), at(18), { eventType: "outOfOffice" });

    expect(openings([afternoonOff], DEFAULT_WORKDAY, beforeWork)).toEqual([open(at(9), at(13))]);
    expect(openings([allDay("2026-10-21", "2026-10-22", "outOfOffice")], DEFAULT_WORKDAY, beforeWork)).toEqual([]);
  });

  it("marks focus time, splitting Openings at its edges", () => {
    const day = [meeting(at(10), at(12), { eventType: "focusTime" }), meeting(at(14), at(15))];

    expect(openings(day, DEFAULT_WORKDAY, beforeWork)).toEqual([
      open(at(9), at(10)),
      open(at(10), at(12), true),
      open(at(12), at(14)),
      open(at(15), at(18)),
    ]);
  });

  it("keeps a focus block whole when focus entries overlap, and a meeting inside it still busy", () => {
    const day = [
      meeting(at(9), at(11), { eventType: "focusTime" }),
      meeting(at(10), at(12), { eventType: "focusTime" }),
      meeting(at(12), at(12, 30)),
    ];

    expect(openings(day, DEFAULT_WORKDAY, beforeWork)).toEqual([open(at(9), at(12), true), open(at(12, 30), at(18))]);
  });

  it("counts a timed entry spanning several days as busy across Today", () => {
    expect(openings([meeting(local(20, 12), local(22, 12))], DEFAULT_WORKDAY, beforeWork)).toEqual([]);
  });
});
