import { z } from "zod";
import { type AppointmentTime, appointmentTimeSchema } from "./appointment.js";

/**
 * The Opening: a stretch of Today's Workday, not yet past, with no busy
 * Appointment in it and long enough to work in. No Source owns it; the Agenda
 * finds Openings from whatever Appointments the store holds.
 */

export const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;

export type Weekday = (typeof WEEKDAYS)[number];

/** The hours the user plans work in, `HH:MM` in the system zone, on the days listed. */
export interface Workday {
  start: string;
  end: string;
  days: Weekday[];
}

export const DEFAULT_WORKDAY: Workday = { start: "09:00", end: "18:00", days: ["mon", "tue", "wed", "thu", "fri"] };

/** Between two ISO instants; `focus` when it lies inside the user's focus time. */
export interface Opening {
  start: string;
  end: string;
  focus: boolean;
}

/** What an Appointment needs for Openings: when it runs, its entry type, and the user's response (null for their own). */
export type PlannedAppointment = AppointmentTime & { eventType: string; response: string | null };

/** Reads a stored `appointment` Item's `data` as a PlannedAppointment, ignoring the other fields. */
export const plannedAppointmentSchema: z.ZodType<PlannedAppointment> = appointmentTimeSchema.and(
  z.object({ eventType: z.string(), response: z.string().nullable() }),
);

const QUARTER_HOUR_MS = 15 * 60_000;
const MIN_OPENING_MS = 30 * 60_000;

interface Span {
  from: number;
  to: number;
}

/**
 * The Openings left in the Workday of `now`'s day, in time order: from now
 * rounded up to the quarter hour, at least 30 minutes each. Accepted, tentative
 * and the user's own timed entries are busy, as is out-of-office (all of the
 * day when all-day); unanswered invitations and other all-day entries are not.
 * Focus time is not busy; it marks the Openings inside it.
 */
export function openings(appointments: readonly PlannedAppointment[], workday: Workday, now: Date): Opening[] {
  if (!workday.days.some((day) => WEEKDAYS.indexOf(day) === now.getDay())) return [];
  if (appointments.some((a) => a.allDay && a.eventType === "outOfOffice")) return [];
  const day = {
    from: Math.max(timeOfDay(now, workday.start), Math.ceil(now.getTime() / QUARTER_HOUR_MS) * QUARTER_HOUR_MS),
    to: timeOfDay(now, workday.end),
  };
  const timed = appointments.flatMap((a) =>
    a.allDay ? [] : [{ ...a, from: Date.parse(a.start), to: Date.parse(a.end) }],
  );
  const busy = timed.filter((a) => a.eventType !== "focusTime" && a.response !== "needsAction");
  const focus = timed.filter((a) => a.eventType === "focusTime");
  return freeSpans(day, busy)
    .flatMap((span) => markFocus(span, focus))
    .filter((opening) => opening.to - opening.from >= MIN_OPENING_MS)
    .map(({ from, to, focus }) => ({ start: new Date(from).toISOString(), end: new Date(to).toISOString(), focus }));
}

function timeOfDay(day: Date, hhmm: string): number {
  const [hours, minutes] = hhmm.split(":").map(Number);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), hours, minutes).getTime();
}

/** What is left of `day` once every busy span is taken out. */
function freeSpans(day: Span, busy: readonly Span[]): Span[] {
  const free: Span[] = [];
  let cursor = day.from;
  for (const span of [...busy].sort((a, b) => a.from - b.from)) {
    if (cursor >= day.to) break;
    if (span.from > cursor) free.push({ from: cursor, to: Math.min(span.from, day.to) });
    cursor = Math.max(cursor, span.to);
  }
  if (cursor < day.to) free.push({ from: cursor, to: day.to });
  return free;
}

/** Cuts `span` at the edges of focus time, marking the pieces inside it. */
function markFocus(span: Span, focus: readonly Span[]): (Span & { focus: boolean })[] {
  const edges = focus.flatMap((f) => [f.from, f.to]).filter((t) => t > span.from && t < span.to);
  const pieces: (Span & { focus: boolean })[] = [];
  let from = span.from;
  for (const to of [...edges.sort((a, b) => a - b), span.to]) {
    if (to === from) continue;
    const inFocus = focus.some((f) => f.from <= from && f.to >= to);
    const last = pieces.at(-1);
    if (last?.focus === inFocus) last.to = to;
    else pieces.push({ from, to, focus: inFocus });
    from = to;
  }
  return pieces;
}
