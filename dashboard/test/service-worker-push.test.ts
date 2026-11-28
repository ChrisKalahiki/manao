import { describe, expect, it, vi } from "vitest";
import { type PushClient, pushWorker } from "../sw/push.js";

const ORIGIN = "https://hub.example.ts.net";

function env(windows: PushClient[] = []) {
  return {
    showNotification: vi.fn(async (_title: string, _options: NotificationOptions) => {}),
    windows: vi.fn(async () => windows),
    openWindow: vi.fn(async (_url: string) => undefined),
    origin: ORIGIN,
  };
}

function client(url: string) {
  return { url, focus: vi.fn(async () => undefined), navigate: vi.fn(async (_url: string) => undefined) };
}

describe("Service worker: Pushes", () => {
  it("shows a Push as a notification with its title, body and tag", async () => {
    // #given
    const worker = env();

    // #when
    await pushWorker(worker).push({ title: "Codex · Manaʻo / 1", body: "blocked", tag: "herdr:local/t1" });

    // #then
    expect(worker.showNotification).toHaveBeenCalledWith("Codex · Manaʻo / 1", {
      body: "blocked",
      tag: "herdr:local/t1",
      icon: "/icon-192.png",
      badge: "/icon-192.png",
    });
  });

  it.each([
    ["no payload", undefined],
    ["a payload missing its tag", { title: "x", body: "y" }],
    ["a payload with a title that is not text", { title: 3, body: "y", tag: "z" }],
  ])("still shows a notification for %s, since every Push must show one", async (_name, data) => {
    const worker = env();

    await pushWorker(worker).push(data);

    expect(worker.showNotification).toHaveBeenCalledWith("Manaʻo", expect.objectContaining({ body: "Something may need you.", tag: "manao:unreadable" }));
  });

  it("opens Today in a new window when the dashboard is not open", async () => {
    const worker = env();

    await pushWorker(worker).click();

    expect(worker.openWindow).toHaveBeenCalledWith("/#today");
  });

  it("brings an open dashboard window to Today instead of opening another", async () => {
    const open = client(`${ORIGIN}/#all`);
    const worker = env([open]);

    await pushWorker(worker).click();

    expect([open.navigate.mock.calls, open.focus.mock.calls.length, worker.openWindow.mock.calls]).toEqual([[["/#today"]], 1, []]);
  });

  it("leaves a window on another origin alone", async () => {
    const other = client("https://elsewhere.example.com/");
    const worker = env([other]);

    await pushWorker(worker).click();

    expect([other.navigate.mock.calls, worker.openWindow.mock.calls]).toEqual([[], [["/#today"]]]);
  });
});
