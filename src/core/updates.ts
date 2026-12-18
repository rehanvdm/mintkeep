// Keeps only the state and the schedule: the shell adapts Electrobun's Updater to `UpdaterPort`. Browser-safe.
import type { InstallUpdateResult, UpdateState } from "../shared/types";

export interface UpdaterPort {
  currentVersion: string;
  /** false: a dev build, or no release URL was built in. */
  supported: boolean;
  /** `version` is the newer one. */
  check(): Promise<{ ok: true; available: boolean; version?: string } | { ok: false; message: string }>;
  download(): Promise<{ ok: true } | { ok: false; message: string }>;
  /** Doesn't return when it works. */
  apply(): Promise<void>;
}

export interface UpdatesDeps {
  port: UpdaterPort;
  now(): number;
  enabled(): Promise<boolean>;
  onChange(): void;
  firstCheckMs?: number;
  intervalMs?: number;
}

const FIRST_CHECK_MS = 30_000;
const INTERVAL_MS = 6 * 3600_000;

export function createUpdates(deps: UpdatesDeps) {
  const { port } = deps;
  let state: UpdateState = { status: port.supported ? "idle" : "unsupported", currentVersion: port.currentVersion };
  let running: Promise<UpdateState> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function set(next: Partial<UpdateState>) {
    state = { ...state, ...next };
    deps.onChange();
  }

  async function run(): Promise<UpdateState> {
    set({ status: "checking", message: undefined });
    const found = await port.check().catch((err: Error) => ({ ok: false as const, message: err.message }));
    const checkedAt = new Date(deps.now()).toISOString();
    if (!found.ok) {
      set({ status: "error", message: `Couldn't check for updates: ${found.message}`, checkedAt });
      return state;
    }
    if (!found.available) {
      set({ status: "up-to-date", version: undefined, checkedAt });
      return state;
    }
    set({ status: "downloading", version: found.version, checkedAt });
    const got = await port.download().catch((err: Error) => ({ ok: false as const, message: err.message }));
    set(got.ok ? { status: "ready" } : { status: "error", message: `Couldn't download version ${found.version}: ${got.message}` });
    return state;
  }

  /** Joins a check that's already running. A downloaded update stays ready. */
  function check(): Promise<UpdateState> {
    if (!port.supported || state.status === "ready") return Promise.resolve(state);
    running ??= run().finally(() => (running = undefined));
    return running;
  }

  function schedule(ms: number) {
    timer = setTimeout(async () => {
      if (await deps.enabled()) await check();
      schedule(deps.intervalMs ?? INTERVAL_MS);
    }, ms);
    (timer as { unref?: () => void }).unref?.();
  }

  return {
    state: () => state,
    check,
    async install(): Promise<InstallUpdateResult> {
      if (state.status !== "ready") return { ok: false, code: "not_ready", message: "There's no downloaded update to install." };
      try {
        await port.apply();
        return { ok: true };
      } catch (err) {
        const message = `Couldn't install the update: ${(err as Error).message}`;
        set({ status: "error", message });
        return { ok: false, code: "failed", message };
      }
    },
    start() {
      if (port.supported && !timer) schedule(deps.firstCheckMs ?? FIRST_CHECK_MS);
    },
    dispose() {
      clearTimeout(timer);
      timer = undefined;
    },
  };
}

export type Updates = ReturnType<typeof createUpdates>;

/** For dev builds, fixture mode and tests. */
export const noUpdates = (currentVersion: string): UpdaterPort => ({
  currentVersion,
  supported: false,
  check: async () => ({ ok: true, available: false }),
  download: async () => ({ ok: true }),
  apply: async () => undefined,
});
