import { fileURLToPath } from "node:url";
import { type Api, startApi } from "../api/server.js";
import type { ItemSink, SourceAdapter } from "../core/types.js";
import { DEFAULT_WORKDAY } from "../opening.js";
import { loadPushKeys } from "../push/keys.js";
import { type AttentionNotifier, createAttentionNotifier } from "../push/notifier.js";
import { createPusher, type Pusher } from "../push/pusher.js";
import type { AgendaConfig } from "../query/queries.js";
import { openStore, type Store } from "../store/store.js";
import { DAY_MS } from "../store/upkeep.js";
import { type AdapterEnvironment, type ApiConfig, agendaConfig, createAdapters, type HubConfig, type PushConfig } from "./config.js";
import { resolvePushKeysPath } from "./paths.js";

/** Vite builds the dashboard into dist/dashboard, beside the built hub's dist/hub. */
const DEFAULT_DASHBOARD_DIR = fileURLToPath(new URL("../dashboard", import.meta.url));

export interface HubOptions {
  /** Where the store lives; ":memory:" for a throwaway one. */
  dbPath: string;
  /** One per enabled Source; any other Source in the store is removed at startup. */
  adapters: SourceAdapter[];
  /** Events older than this are pruned at startup and daily. */
  eventRetentionDays: number;
  /** Started after the Adapters; left out or `false` runs no API. */
  api?: ApiConfig | false;
  /** What the API's Agenda reads from the config; by default the default Workday and no Source of Appointments. */
  agendaConfig?: AgendaConfig;
  /** The built dashboard the API serves; defaults to the one built next to the hub. */
  dashboardDir?: string;
  /** Left out, the hub sends no Push and the API has no push routes. */
  push?: PushConfig;
  /** Where the Push keys live; defaults to `resolvePushKeysPath()`. */
  pushKeysFile?: string;
  /** How long Attention rises gather into one Push; default 30 seconds. Tests shorten it. */
  pushBatchMs?: number;
  /** The clock for the store and every Adapter. */
  now?: () => Date;
  log?: (line: string) => void;
}

export type ConfiguredHubOptions = Pick<HubOptions, "dbPath" | "dashboardDir" | "pushKeysFile" | "now" | "log"> & AdapterEnvironment;

/** The single writer (ADR 0001): owns the store and every Adapter feeding it. */
export interface Hub {
  readonly store: Store;
  /** Where the API listens, e.g. `http://127.0.0.1:7420`; null when it is off. */
  readonly apiUrl: string | null;
  /** Sends Pushes to the subscribed devices; null when `push` is off. */
  readonly pusher: Pusher | null;
  /** Closes the API, stops pruning and every Adapter, then closes the store. */
  stop(): Promise<void>;
}

/**
 * If the Push keys cannot be read, an Adapter or the API fails to start,
 * stops what already started, closes the store and rethrows.
 */
export async function startHub(opts: HubOptions): Promise<Hub> {
  const log = opts.log ?? console.log;
  const now = opts.now ?? (() => new Date());
  const store = openStore(opts.dbPath, { now });

  for (const source of store.removeSourcesExcept(opts.adapters.map((a) => a.id))) {
    log(`manao: removed ${source} from the store; it is no longer in the config`);
  }
  const prune = () => store.pruneEvents(opts.eventRetentionDays);
  prune();
  const pruneTimer = setInterval(prune, DAY_MS);

  const started: SourceAdapter[] = [];
  let api: Api | undefined;
  let notifier: AttentionNotifier | undefined;
  const stop = async () => {
    await api?.close();
    clearInterval(pruneTimer);
    await Promise.all(started.map((a) => a.stop()));
    await notifier?.stop();
    store.close();
  };

  let pusher: Pusher | null = null;
  try {
    if (opts.push) {
      const keys = await loadPushKeys(opts.pushKeysFile ?? resolvePushKeysPath());
      pusher = createPusher({ store, keys, log });
      notifier = createAttentionNotifier(
        { pusher, items: store.items, quietHours: opts.push.quietHours, now, log, batchMs: opts.pushBatchMs },
        store.items.list(),
      );
    }
    const sink = notifier ? notifyingSink(store, notifier) : store;
    for (const adapter of opts.adapters) {
      await adapter.start(sink, {
        items: store.items.list().filter((item) => item.source === adapter.id),
        latestMeasurementDate: store.measurements.latestDate(adapter.id),
        latestEvents: store.events.latestOfEachKind(adapter.id),
      });
      started.push(adapter);
    }
    if (opts.api) {
      const dashboardDir = opts.dashboardDir ?? DEFAULT_DASHBOARD_DIR;
      const agenda = opts.agendaConfig ?? { workday: DEFAULT_WORKDAY, appointments: false };
      const push = pusher ? { publicKey: pusher.publicKey, pusher } : undefined;
      api = await startApi({ store, port: opts.api.port, now, agendaConfig: agenda, dashboardDir, push, log });
    }
  } catch (err) {
    await stop();
    throw err;
  }

  return { store, apiUrl: api?.url ?? null, pusher, stop };
}

/** The store as Adapters write to it, telling the notifier of each Items write that succeeded. */
function notifyingSink(store: Store, notifier: AttentionNotifier): ItemSink {
  return {
    replaceItems(source, type, items) {
      store.replaceItems(source, type, items);
      notifier.written(source, type, items);
    },
    emitEvents: (events) => store.emitEvents(events),
    reportHealth: (source, health) => store.reportHealth(source, health),
    writeMeasurements: (source, measurements) => store.writeMeasurements(source, measurements),
  };
}

/** Starts the hub `config` describes: one Adapter per enabled Source, all on the hub's clock. */
export function startHubFromConfig(config: HubConfig, opts: ConfiguredHubOptions): Promise<Hub> {
  const { googleEndpoints, googleTimeoutMs, ...hubOptions } = opts;
  return startHub({
    ...hubOptions,
    adapters: createAdapters(config, opts.now, { googleEndpoints, googleTimeoutMs }),
    eventRetentionDays: config.eventRetentionDays,
    api: config.api,
    agendaConfig: agendaConfig(config),
    push: config.push,
  });
}
