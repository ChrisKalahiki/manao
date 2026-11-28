import http from "node:http";
import type { AddressInfo } from "node:net";
import type { Store } from "../store/store.js";
import { ParamError, readParams } from "../query/params.js";
import type { AgendaConfig } from "../query/queries.js";
import { type Dashboard, openDashboard, SECURITY_HEADERS } from "./dashboard.js";
import {
  MAX_BODY_BYTES,
  PUSH_KEY_PATH,
  PUSH_SUBSCRIPTION_PATH,
  type PushApi,
  type PushKeyResult,
  pushKey,
  SUBSCRIPTION_METHODS,
  type SubscriptionMethod,
  writeSubscription,
} from "./push.js";
import { ROUTES, type Route } from "./routes.js";

export interface ApiOptions {
  store: Store;
  /** 0 picks a free port. */
  port: number;
  /** The hub's clock; every response carries it as `now`. */
  now: () => Date;
  agendaConfig: AgendaConfig;
  /** The built dashboard, served at every path outside /api. */
  dashboardDir: string;
  /** Present when `push` is on; without it the push paths are 404s. */
  push?: PushApi;
  log: (line: string) => void;
}

/** The HTTP API, listening on 127.0.0.1; read-only but for push subscriptions (ADR 0003). */
export interface Api {
  /** Where it listens, e.g. `http://127.0.0.1:7420`. */
  readonly url: string;
  /** Stops listening and drops open connections. */
  close(): Promise<void>;
}

interface Reply {
  status: number;
  /** JSON, or a dashboard file's bytes. */
  body: ({ now: string } & (ReturnType<Route> | PushKeyResult | Record<never, never>)) | { error: string } | Buffer;
  headers?: http.OutgoingHttpHeaders;
}

const HOST = "127.0.0.1";
/** What `tailscale serve` may pass through as the Host. */
const TAILNET_HOST = /^([a-z0-9-]+\.)+ts\.net(:\d+)?$/;

/** Starts listening on `port`; fails naming the port if it cannot. */
export async function startApi(opts: ApiOptions): Promise<Api> {
  const server = http.createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", (err: NodeJS.ErrnoException) =>
      reject(new Error(`manao: cannot start the API on ${HOST}:${opts.port} (${err.code ?? err.message})`, { cause: err })),
    );
    server.listen(opts.port, HOST, () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  const allowedHosts = new Set([`localhost:${port}`, `${HOST}:${port}`]);
  const dashboard = openDashboard(opts.dashboardDir);
  if (!dashboard.built) opts.log(`manao: no dashboard in ${opts.dashboardDir}; run \`bun run build\` to serve it`);

  server.on("request", (req: http.IncomingMessage, res: http.ServerResponse) => {
    answer(req, allowedHosts, dashboard, opts)
      .catch((err: unknown): Reply => {
        opts.log(`manao: API error on ${req.method} ${req.url}: ${err instanceof Error ? err.stack : String(err)}`);
        return { status: 500, body: { error: "Internal error" } };
      })
      .then((reply) => send(res, reply))
      .catch((err: unknown) => opts.log(`manao: API could not reply to ${req.method} ${req.url}: ${err instanceof Error ? err.message : String(err)}`));
  });

  return {
    url: `http://${HOST}:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

function send(res: http.ServerResponse, reply: Reply): void {
  if (Buffer.isBuffer(reply.body)) {
    res.writeHead(reply.status, reply.headers);
    res.end(reply.body);
    return;
  }
  res.writeHead(reply.status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...reply.headers,
  });
  res.end(JSON.stringify(reply.body));
}

/**
 * The guards every endpoint and dashboard file shares, in order: Host (403),
 * method (405), path (404), parameters (400). A write (POST or DELETE, only on
 * the subscription path) then needs a JSON content type (415, which a
 * cross-origin page cannot send without a preflight the hub never answers), a
 * body within the limit (413) and of the right shape (400).
 */
async function answer(
  req: http.IncomingMessage,
  allowedHosts: ReadonlySet<string>,
  dashboard: Dashboard,
  opts: ApiOptions,
): Promise<Reply> {
  const url = new URL(req.url ?? "/", `http://${HOST}`);
  const isApi = url.pathname === "/api" || url.pathname.startsWith("/api/");
  const refusalHeaders = isApi ? {} : SECURITY_HEADERS;
  const host = req.headers.host?.toLowerCase();
  if (host === undefined || !(allowedHosts.has(host) || TAILNET_HOST.test(host))) {
    const error = `Host ${req.headers.host ?? "(none)"} is not allowed`;
    return { status: 403, body: { error }, headers: refusalHeaders };
  }
  const writes = url.pathname === PUSH_SUBSCRIPTION_PATH;
  const method = req.method ?? "";
  if (writes ? !isSubscriptionMethod(method) : method !== "GET") {
    const error = writes ? `${method} is not allowed on ${url.pathname}` : `${method} is not allowed; the API is read-only`;
    return { status: 405, body: { error }, headers: { allow: writes ? SUBSCRIPTION_METHODS.join(", ") : "GET", ...refusalHeaders } };
  }
  if (!isApi) return dashboard.serve((req.url ?? "/").split("?")[0] ?? "/");
  const route = ROUTES.get(url.pathname);
  const isPushPath = url.pathname === PUSH_KEY_PATH || writes;
  const push = isPushPath ? opts.push : undefined;
  const now = opts.now();
  try {
    if (route) return { status: 200, body: { now: now.toISOString(), ...route(url.searchParams, opts.store, now, opts.agendaConfig) } };
    if (push && isSubscriptionMethod(method)) return await write(req, url, method, opts.store, push, now);
    if (push) return { status: 200, body: { now: now.toISOString(), ...pushKey(url.searchParams, push) } };
  } catch (err) {
    if (err instanceof ParamError) return { status: 400, body: { error: err.message } };
    throw err;
  }
  const error = isPushPath ? `No such path: ${url.pathname} (push is off in the config)` : `No such path: ${url.pathname}`;
  return { status: 404, body: { error } };
}

function isSubscriptionMethod(method: string): method is SubscriptionMethod {
  return SUBSCRIPTION_METHODS.some((m) => m === method);
}

async function write(
  req: http.IncomingMessage,
  url: URL,
  method: SubscriptionMethod,
  store: Store,
  push: PushApi,
  now: Date,
): Promise<Reply> {
  readParams(url.searchParams, {});
  const type = req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
  if (type !== "application/json") {
    return { status: 415, body: { error: `${method} ${url.pathname} takes only Content-Type: application/json` } };
  }
  const text = await readBody(req, MAX_BODY_BYTES);
  if (text === undefined) {
    // The rest of the body is never read, so the connection cannot carry another request.
    return { status: 413, body: { error: `The body must be at most ${MAX_BODY_BYTES} bytes` }, headers: { connection: "close" } };
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new ParamError("the body must be JSON");
  }
  writeSubscription(method, json, store, push);
  return { status: method === "POST" ? 201 : 200, body: { now: now.toISOString() } };
}

/** The request's body as text, or undefined once it passes `limit` bytes (by its Content-Length or as it arrives). */
function readBody(req: http.IncomingMessage, limit: number): Promise<string | undefined> {
  if (Number(req.headers["content-length"] ?? 0) > limit) return Promise.resolve(undefined);
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        req.pause();
        resolve(undefined);
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}
