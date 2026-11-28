import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Hub, startHub } from "../src/hub/hub.js";
import { loadPushKeys } from "../src/push/keys.js";
import { fakeDevice } from "./push-helper.js";

interface Reply {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: unknown;
}

interface Request {
  method?: string;
  headers?: http.OutgoingHttpHeaders;
  body?: string;
}

/** Sets Content-Length on a body, as a browser does; Node frames a DELETE's body only then. Chunked bodies stay chunked. */
function request(url: string, { method = "GET", headers = {}, body }: Request = {}): Promise<Reply> {
  const length = body === undefined || headers["transfer-encoding"] ? {} : { "content-length": Buffer.byteLength(body) };
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers: { ...length, ...headers } }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        text += chunk;
      });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: JSON.parse(text) }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

const NOW = new Date("2026-11-28T10:00:00.000Z");
const JSON_TYPE = { "content-type": "application/json" };
// An endpoint the hub cannot reach, so the confirmation Push fails fast and is logged.
const ENDPOINT = "https://127.0.0.1:9/push/phone";
const SUBSCRIPTION = fakeDevice(ENDPOINT).subscription;

describe("API: push subscriptions", () => {
  let dir: string;
  let hub: Hub | undefined;
  let log: string[];

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "manao-api-push-"));
    log = [];
  });
  afterEach(async () => {
    await hub?.stop();
    hub = undefined;
    rmSync(dir, { recursive: true, force: true });
  });

  async function start(push = true): Promise<Hub> {
    hub = await startHub({
      dbPath: ":memory:",
      adapters: [],
      eventRetentionDays: 30,
      api: { port: 0 },
      push: push ? { quietHours: { start: "22:00", end: "08:00" } } : undefined,
      pushKeysFile: path.join(dir, "push-keys.json"),
      now: () => NOW,
      log: (line) => log.push(line),
    });
    return hub;
  }

  const call = (target: Hub, pathname: string, req?: Request) => request(`${target.apiUrl}${pathname}`, req);
  const subscribe = (target: Hub, body: unknown = SUBSCRIPTION, headers: http.OutgoingHttpHeaders = JSON_TYPE) =>
    call(target, "/api/push/subscription", { method: "POST", headers, body: JSON.stringify(body) });

  describe("GET /api/push/key", () => {
    it("answers the hub's public key, the one in the keys file", async () => {
      // #given
      const target = await start();

      // #when
      const reply = await call(target, "/api/push/key");

      // #then
      const { publicKey } = await loadPushKeys(path.join(dir, "push-keys.json"));
      expect(reply).toMatchObject({ status: 200, body: { now: NOW.toISOString(), publicKey } });
    });

    it("refuses an unknown parameter by name", async () => {
      const reply = await call(await start(), "/api/push/key?x=1");

      expect(reply).toMatchObject({ status: 400, body: { error: "x is not a known parameter (expected none)" } });
    });
  });

  describe("POST /api/push/subscription", () => {
    it("stores the device's subscription and answers 201", async () => {
      const target = await start();

      const reply = await subscribe(target, { ...SUBSCRIPTION, expirationTime: null });

      expect(reply).toMatchObject({ status: 201, body: { now: NOW.toISOString() } });
      expect(target.store.pushSubscriptions.list()).toEqual([{ ...SUBSCRIPTION, createdAt: NOW.toISOString() }]);
    });

    it("sends that device a confirmation Push", async () => {
      const target = await start();

      await subscribe(target);

      await expect.poll(() => log).toContainEqual(expect.stringMatching(/^manao: a Push to https:\/\/127\.0\.0\.1:9 failed \(/));
    });

    it("sends no second confirmation when the same device POSTs its subscription again", async () => {
      const target = await start();
      await subscribe(target);
      await expect.poll(() => log.filter((line) => line.includes("a Push to"))).toHaveLength(1);

      const reply = await subscribe(target);
      await new Promise((resolve) => setTimeout(resolve, 100));

      expect(reply.status).toBe(201);
      expect(log.filter((line) => line.includes("a Push to"))).toHaveLength(1);
    });

    it("takes a JSON content type with a charset", async () => {
      const reply = await subscribe(await start(), SUBSCRIPTION, { "content-type": "Application/JSON; charset=utf-8" });

      expect(reply.status).toBe(201);
    });

    it.each([
      ["no content type", {}],
      ["a form, as a cross-origin page can send without a preflight", { "content-type": "application/x-www-form-urlencoded" }],
      ["plain text, as a cross-origin page can send without a preflight", { "content-type": "text/plain" }],
    ])("refuses %s with 415, storing nothing", async (_name, headers) => {
      const target = await start();

      const reply = await subscribe(target, SUBSCRIPTION, headers);

      expect(reply).toMatchObject({ status: 415, body: { error: "POST /api/push/subscription takes only Content-Type: application/json" } });
      expect(target.store.pushSubscriptions.list()).toEqual([]);
    });

    it.each([
      ["a body that is not JSON", "{", "the body must be JSON"],
      ["a JSON body that is not an object", "[]", "the body must be a JSON object"],
      ["an http: endpoint", JSON.stringify({ ...SUBSCRIPTION, endpoint: "http://push.example/x" }), "endpoint must be an https: URL"],
      ["no endpoint", JSON.stringify({ keys: SUBSCRIPTION.keys }), "endpoint must be a string"],
      ["no keys", JSON.stringify({ endpoint: ENDPOINT }), "keys must be an object"],
      ["a p256dh that is not a P-256 point", JSON.stringify({ ...SUBSCRIPTION, keys: { ...SUBSCRIPTION.keys, p256dh: "AAAA" } }), "keys.p256dh must decode to 65 bytes"],
      ["an auth secret that is not base64url", JSON.stringify({ ...SUBSCRIPTION, keys: { ...SUBSCRIPTION.keys, auth: "a+b/" } }), "keys.auth must be base64url"],
      ["an endpoint over 2048 characters", JSON.stringify({ ...SUBSCRIPTION, endpoint: `https://push.example/${"x".repeat(2048)}` }), "endpoint must be at most 2048 characters"],
    ])("refuses %s with 400 naming the field", async (_name, body, error) => {
      const target = await start();

      const reply = await call(target, "/api/push/subscription", { method: "POST", headers: JSON_TYPE, body });

      expect(reply).toMatchObject({ status: 400, body: { error } });
      expect(target.store.pushSubscriptions.list()).toEqual([]);
    });

    it("refuses a body over 4096 bytes with 413", async () => {
      const target = await start();

      const reply = await subscribe(target, { ...SUBSCRIPTION, padding: "x".repeat(5000) });

      expect(reply).toMatchObject({ status: 413, body: { error: "The body must be at most 4096 bytes" } });
      expect(target.store.pushSubscriptions.list()).toEqual([]);
    });

    it("refuses a body over 4096 bytes sent without a Content-Length", async () => {
      const target = await start();

      const reply = await call(target, "/api/push/subscription", {
        method: "POST",
        headers: { ...JSON_TYPE, "transfer-encoding": "chunked" },
        body: JSON.stringify({ ...SUBSCRIPTION, padding: "x".repeat(5000) }),
      });

      expect(reply.status).toBe(413);
    });

    it("refuses a Host outside the allowed ones with 403 before reading the body", async () => {
      const target = await start();

      const reply = await subscribe(target, SUBSCRIPTION, { ...JSON_TYPE, host: "evil.example:80" });

      expect(reply).toMatchObject({ status: 403, body: { error: "Host evil.example:80 is not allowed" } });
      expect(target.store.pushSubscriptions.list()).toEqual([]);
    });
  });

  describe("DELETE /api/push/subscription", () => {
    it("removes the device's subscription", async () => {
      const target = await start();
      await subscribe(target);

      const reply = await call(target, "/api/push/subscription", { method: "DELETE", headers: JSON_TYPE, body: JSON.stringify({ endpoint: ENDPOINT }) });

      expect(reply).toMatchObject({ status: 200, body: { now: NOW.toISOString() } });
      expect(target.store.pushSubscriptions.list()).toEqual([]);
    });

    it("answers 200 for a subscription already gone, so turning off twice is harmless", async () => {
      const reply = await call(await start(), "/api/push/subscription", {
        method: "DELETE",
        headers: JSON_TYPE,
        body: JSON.stringify({ endpoint: ENDPOINT }),
      });

      expect(reply.status).toBe(200);
    });

    it("refuses a DELETE without the JSON content type with 415", async () => {
      const target = await start();
      await subscribe(target);

      const reply = await call(target, "/api/push/subscription", { method: "DELETE", body: JSON.stringify({ endpoint: ENDPOINT }) });

      expect(reply.status).toBe(415);
      expect(target.store.pushSubscriptions.list()).toHaveLength(1);
    });
  });

  describe("methods", () => {
    it.each(["GET", "PUT", "PATCH"])("refuses %s on the subscription path with 405, allowing POST and DELETE", async (method) => {
      const reply = await call(await start(), "/api/push/subscription", { method, headers: JSON_TYPE });

      expect(reply).toMatchObject({ status: 405, headers: { allow: "POST, DELETE" } });
    });

    it.each(["/api/items", "/api/agenda", "/api/push/key", "/"])("still refuses POST on %s with 405, allowing GET", async (pathname) => {
      const reply = await call(await start(), pathname, { method: "POST", headers: JSON_TYPE, body: "{}" });

      expect(reply).toMatchObject({ status: 405, headers: { allow: "GET" } });
    });
  });

  describe("with push off", () => {
    it.each([
      ["GET", "/api/push/key"],
      ["POST", "/api/push/subscription"],
      ["DELETE", "/api/push/subscription"],
    ])("answers %s %s with 404 saying push is off", async (method, pathname) => {
      const reply = await call(await start(false), pathname, { method, headers: JSON_TYPE, body: JSON.stringify(SUBSCRIPTION) });

      expect(reply).toMatchObject({ status: 404, body: { error: `No such path: ${pathname} (push is off in the config)` } });
    });

    it("makes no keys file and no Pusher", async () => {
      const target = await start(false);

      expect(target.pusher).toBeNull();
      expect(existsSync(path.join(dir, "push-keys.json"))).toBe(false);
    });
  });

  describe("keys at startup", () => {
    it("keeps the same public key across restarts, so subscribed devices keep working", async () => {
      const first = (await call(await start(), "/api/push/key")).body;
      await hub?.stop();

      const second = (await call(await start(), "/api/push/key")).body;

      expect(second).toEqual(first);
    });

    it("refuses to start with a corrupt keys file, naming it, and closes what it opened", async () => {
      writeFileSync(path.join(dir, "push-keys.json"), "{");

      await expect(start()).rejects.toThrow(`the Push keys ${path.join(dir, "push-keys.json")} are corrupt (not valid JSON)`);
      hub = undefined;
    });
  });
});
