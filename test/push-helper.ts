import { createDecipheriv, createECDH, hkdfSync, randomBytes } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { PushSubscriptionKeys } from "../src/store/push-subscriptions.js";

/** A browser's side of a subscription: the keys it hands the hub, and the private half to decrypt with. */
export interface FakeDevice {
  subscription: PushSubscriptionKeys;
  /** Decrypts an aes128gcm Push body (RFC 8188, keys per RFC 8291) back to the text the hub sent. */
  decrypt(body: Buffer): string;
}

export function fakeDevice(endpoint: string): FakeDevice {
  const ecdh = createECDH("prime256v1");
  const devicePublic = ecdh.generateKeys();
  const authSecret = randomBytes(16);
  return {
    subscription: { endpoint, keys: { p256dh: devicePublic.toString("base64url"), auth: authSecret.toString("base64url") } },
    decrypt(body) {
      const salt = body.subarray(0, 16);
      const idLength = body.readUInt8(20);
      const serverPublic = body.subarray(21, 21 + idLength);
      const record = body.subarray(21 + idLength);
      const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), devicePublic, serverPublic]);
      const ikm = Buffer.from(hkdfSync("sha256", ecdh.computeSecret(serverPublic), authSecret, keyInfo, 32));
      const key = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
      const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
      const decipher = createDecipheriv("aes-128-gcm", key, nonce);
      decipher.setAuthTag(record.subarray(-16));
      const padded = Buffer.concat([decipher.update(record.subarray(0, -16)), decipher.final()]);
      // The last record ends with a 0x02 delimiter, then any zero padding.
      return padded.subarray(0, padded.lastIndexOf(2)).toString("utf8");
    },
  };
}

export interface ReceivedPush {
  path: string;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

/** A push service on 127.0.0.1: records each Push and answers each path with the status set for it (201 by default). */
export class FakePushService {
  readonly received: ReceivedPush[] = [];
  readonly statuses = new Map<string, number>();
  private readonly server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const path = req.url ?? "/";
      this.received.push({ path, headers: req.headers, body: Buffer.concat(chunks) });
      res.writeHead(this.statuses.get(path) ?? 201).end();
    });
  });

  async listen(): Promise<this> {
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    return this;
  }

  /** The endpoint of a device subscribed at `path`. */
  endpoint(path: string): string {
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}${path}`;
  }

  async close(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}
