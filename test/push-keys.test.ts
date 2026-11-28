import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadPushKeys } from "../src/push/keys.js";

describe("Push keys", () => {
  let dir: string;
  let file: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "manao-push-keys-"));
    file = path.join(dir, "manao", "push-keys.json");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("makes a key pair once, owner-only, and reads the same pair back every time after", async () => {
    // #given
    const first = await loadPushKeys(file);

    // #when
    const second = await loadPushKeys(file);

    // #then
    expect(second).toEqual(first);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(first);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("makes a P-256 public key a browser takes as its applicationServerKey", async () => {
    const { publicKey } = await loadPushKeys(file);

    const point = Buffer.from(publicKey, "base64url");
    expect([point.length, point[0]]).toEqual([65, 4]);
  });

  it.each([
    ["not JSON", "{", "not valid JSON"],
    ["a missing private key", JSON.stringify({ publicKey: Buffer.alloc(65, 4).toString("base64url") }), "privateKey"],
    ["a public key of the wrong length", JSON.stringify({ publicKey: "AAAA", privateKey: Buffer.alloc(32).toString("base64url") }), "publicKey must decode to 65 bytes"],
  ])("refuses a file with %s, naming it, and leaves it as it was", async (_name, text, problem) => {
    writeFileSync(path.join(dir, "keys.json"), text);

    await expect(loadPushKeys(path.join(dir, "keys.json"))).rejects.toThrow(`the Push keys ${path.join(dir, "keys.json")} are corrupt (`);
    await expect(loadPushKeys(path.join(dir, "keys.json"))).rejects.toThrow(problem);
    expect(readFileSync(path.join(dir, "keys.json"), "utf8")).toBe(text);
  });
});
