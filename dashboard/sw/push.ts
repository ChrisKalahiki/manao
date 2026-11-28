/** What a Push carries, as the hub's Pusher sends it. */
export interface PushMessage {
  title: string;
  body: string;
  /** A later notification with the same tag replaces this one. */
  tag: string;
}

/** The parts of a window client a notification click uses; the browser's `WindowClient` fits it. */
export interface PushClient {
  readonly url: string;
  focus(): Promise<unknown>;
  navigate(url: string): Promise<unknown>;
}

export interface PushWorkerEnv {
  showNotification(title: string, options: NotificationOptions): Promise<void>;
  /** The dashboard's open windows. */
  windows(): Promise<readonly PushClient[]>;
  openWindow(url: string): Promise<unknown>;
  /** The worker's own origin; windows on any other are left alone. */
  origin: string;
}

export interface PushWorker {
  /** Shows the Push's notification; `data` is its payload as JSON, or undefined when it has none or it is not JSON. */
  push(data: unknown): Promise<void>;
  /** Brings the dashboard up on Today, in an open window if there is one. */
  click(): Promise<void>;
}

export const TODAY_PATH = "/#today";
const ICON = "/icon-192.png";
/** A Push must show a notification, so one this version cannot read still says something. */
const FALLBACK: PushMessage = { title: "Manaʻo", body: "Something may need you.", tag: "manao:unreadable" };

export function pushWorker(env: PushWorkerEnv): PushWorker {
  return {
    push(data) {
      const message = readMessage(data);
      return env.showNotification(message.title, { body: message.body, tag: message.tag, icon: ICON, badge: ICON });
    },
    async click() {
      const open = (await env.windows()).find((client) => new URL(client.url).origin === env.origin);
      if (!open) {
        await env.openWindow(TODAY_PATH);
        return;
      }
      await open.navigate(TODAY_PATH);
      await open.focus();
    },
  };
}

function readMessage(data: unknown): PushMessage {
  if (typeof data !== "object" || data === null || !("title" in data && "body" in data && "tag" in data)) return FALLBACK;
  const { title, body, tag } = data;
  return typeof title === "string" && typeof body === "string" && typeof tag === "string" ? { title, body, tag } : FALLBACK;
}
