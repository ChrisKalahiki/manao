import { readFile } from "node:fs/promises";
import { generateVAPIDKeys } from "web-push";
import { z } from "zod";
import { writePrivateJson } from "../private-file.js";

/** The hub's VAPID key pair, base64url as the browser's `applicationServerKey` takes the public one. */
export interface PushKeys {
  publicKey: string;
  privateKey: string;
}

/** base64url text that decodes to exactly `bytes` bytes. */
export const base64urlBytes = (bytes: number) =>
  z
    .string()
    .regex(/^[A-Za-z0-9_-]+$/, "must be base64url")
    .refine((text) => Buffer.from(text, "base64url").length === bytes, `must decode to ${bytes} bytes`);

const pushKeysSchema = z.object({
  // An uncompressed P-256 point, as `generateVAPIDKeys` writes it, and its 32-byte private scalar.
  publicKey: base64urlBytes(65),
  privateKey: base64urlBytes(32),
});

/**
 * The keys in `file`, or a new pair written there (owner-only) when it does
 * not exist, so every device's subscription keeps working across restarts.
 * An unreadable or corrupt file throws naming it: replacing it would silently
 * cut off every subscribed device.
 */
export async function loadPushKeys(file: string): Promise<PushKeys> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw new Error(`manao: cannot read the Push keys ${file} (${(error as NodeJS.ErrnoException).code ?? error})`, { cause: error });
    }
    const keys = generateVAPIDKeys();
    await writePrivateJson(file, keys);
    return keys;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw corrupt(file, "not valid JSON");
  }
  const keys = pushKeysSchema.safeParse(raw);
  if (!keys.success) {
    const issue = keys.error.issues[0];
    throw corrupt(file, `${issue?.path.join(".") || "keys"} ${issue?.message}`);
  }
  return keys.data;
}

const corrupt = (file: string, problem: string) =>
  new Error(`manao: the Push keys ${file} are corrupt (${problem}); restore them, or delete the file to make new ones and turn notifications on again on each device`);
