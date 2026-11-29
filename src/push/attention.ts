import { z } from "zod";
import { APPOINTMENT_ITEM_TYPE, appointmentStatus, appointmentTimeSchema } from "../appointment.js";
import type { HubItem } from "../core/types.js";
import type { QuietHours } from "../hub/config.js";
import type { PushMessage } from "./pusher.js";

/**
 * The pure rules behind Pushes about what needs the user: which writes are
 * rises, what a Push about some Items and Sources says, and when quiet hours
 * hold them back.
 */

type ItemIdentity = Pick<HubItem, "source" | "type" | "id">;

/** Unambiguous for any Source, type and id. */
export function itemKey(item: ItemIdentity): string {
  return JSON.stringify([item.source, item.type, item.id]);
}

export interface AttentionRises {
  /** The Items that raise Attention now and did not before, in the order written. */
  rises: HubItem[];
  /** The keys of every Item in `items` raising Attention: the next write's `before`. */
  raised: Set<string>;
}

/**
 * Compares one write of a Source's Items of one type against the keys of
 * those that raised Attention before it. An Item that left the set and comes
 * back raising Attention rises again.
 */
export function attentionRises(before: ReadonlySet<string>, items: readonly HubItem[]): AttentionRises {
  const raising = items.filter((item) => item.attention);
  return { rises: raising.filter((item) => !before.has(itemKey(item))), raised: new Set(raising.map(itemKey)) };
}

/** An Item as a Push names it: what the store holds now, with whether its Source is Healthy. */
export interface PushedItem extends HubItem {
  sourceOk: boolean;
}

/** How many Items a Push about several names before "and N more". */
const NAMED_MAX = 3;
/** The tag of a Push about several Items, so a newer one replaces it. */
export const ATTENTION_TAG = "manao:attention";

/** A Source as a Push names it: its id and its Health `error`, null when it simply stopped reporting. */
export interface BrokenSource {
  source: string;
  error?: string | null;
}

/**
 * One Push for `items` and `sources` (at least one between them): a single one
 * by name, tagged with it, or several counted with the first three named.
 */
export function attentionPush(items: readonly PushedItem[], now: Date, sources: readonly BrokenSource[] = []): PushMessage {
  const lines = [...items.map((item) => attentionLine(item, now)), ...sources.map(sourceLine)];
  const [item] = items;
  const [source] = sources;
  if (lines.length === 1 && item) return { title: "Needs you", body: lines.join(""), tag: `manao:item:${item.source}:${item.type}:${item.id}` };
  if (lines.length === 1 && source) return { title: "Needs you", body: lines.join(""), tag: `manao:source:${source.source}` };
  const named = lines.slice(0, NAMED_MAX);
  const more = lines.length - named.length;
  return {
    title: `${lines.length} things need you`,
    body: [...named, ...(more > 0 ? [`and ${more} more`] : [])].join("\n"),
    tag: ATTENTION_TAG,
  };
}

/** What a Source id's prefix names, as a Push says it; another Source keeps its id. */
const SOURCE_NAMES: Record<string, string> = {
  herdr: "Herdr",
  "brain-dump": "Brain-Dump",
  "google-calendar": "Google Calendar",
  "google-health": "Google Health",
  "paper-bot": "paper-bot",
};

/** "Google Calendar is not working: not connected: run `manao auth google`". */
export function sourceLine({ source, error }: BrokenSource): string {
  const name = SOURCE_NAMES[source.split(":")[0] ?? ""] ?? source;
  return `${name} is not working: ${error ?? "it stopped reporting"}`;
}

const agentSchema = z.object({
  where: z.string().nullable(),
  agentKind: z.string().nullable(),
  name: z.string().nullable(),
  statusLabel: z.string().nullable(),
});

const AGENT_WORDS: Record<string, string> = { needs_attention: "blocked", finished: "finished" };

/** "Codex · Manaʻo / 1: blocked", "Standup: starts 10:00", else "<title>: <Status>"; "(last known)" when Stale. */
export function attentionLine(item: PushedItem, now: Date): string {
  const line = describe(item, now);
  return item.sourceOk ? line : `${line} (last known)`;
}

function describe(item: HubItem, now: Date): string {
  if (item.type === "agent") {
    const agent = agentSchema.safeParse(item.data);
    if (agent.success) {
      const { where, agentKind, name, statusLabel } = agent.data;
      const who = agentKind ?? name ?? "agent";
      return `${where ? `${who} · ${where}` : who}: ${statusLabel ?? AGENT_WORDS[item.status] ?? item.status}`;
    }
  }
  if (item.type === APPOINTMENT_ITEM_TYPE) {
    const time = appointmentTimeSchema.safeParse(item.data);
    if (time.success && !time.data.allDay) {
      const when = appointmentStatus(time.data, now) === "upcoming" ? `starts ${clockTime(new Date(time.data.start))}` : "now";
      return `${item.title}: ${when}`;
    }
  }
  return `${item.title}: ${item.status}`;
}

/** HH:MM in the system zone. */
function clockTime(date: Date): string {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const pad = (n: number) => String(n).padStart(2, "0");

const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

/** Whether `now`, in the system zone, is inside quiet hours: from `start` until `end`, past midnight when `start` is later. */
export function inQuietHours(now: Date, quiet: QuietHours): boolean {
  const minute = now.getHours() * 60 + now.getMinutes();
  const start = minutesOf(quiet.start);
  const end = minutesOf(quiet.end);
  return start < end ? minute >= start && minute < end : minute >= start || minute < end;
}

/** The first time after `now` that quiet hours end. */
export function quietHoursEnd(now: Date, quiet: QuietHours): Date {
  const end = new Date(now);
  end.setHours(Number(quiet.end.slice(0, 2)), Number(quiet.end.slice(3, 5)), 0, 0);
  if (end.getTime() <= now.getTime()) end.setDate(end.getDate() + 1);
  return end;
}
