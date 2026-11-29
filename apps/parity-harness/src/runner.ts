/**
 * Probe runner — executes the probe battery against one runtime adapter and
 * produces one cell per probe. Timing is measured per probe; unsupported is a
 * first-class state, distinct from fail.
 *
 * Retry policy lives in `core/retry.ts` (pure, unit-tested); this module
 * only supplies the deadline-aware attempt implementation.
 */
import type { ProbeCell, ProbeDefinition, ProbeRow, RuntimeAdapter, RuntimeId } from "./types.js";
import { UnsupportedError } from "./types.js";
import { runProbeWithRetry } from "./core/retry.js";

export interface RuntimeRunResult {
  id: RuntimeId;
  bootMs: number;
  rows: ProbeRow[];
  timings: Record<string, number>;
}

/**
 * Probe deadlines are multiplied by this factor before use. Slow CI runners
 * and cold WebContainer boots need more headroom than a developer laptop; the
 * knob exists so a flaky "timeout" verdict can be retried with a longer
 * deadline without editing the battery. `1` (the default) means "use the
 * probe's declared timeout verbatim".
 */
export interface RunOptions {
  /** Multiplier applied to every probe's `timeoutMs`. Default 1. */
  timeoutScale?: number;
  /** Boot deadline in ms. Default 180_000. */
  bootTimeoutMs?: number;
}

export const DEFAULT_BOOT_TIMEOUT_MS = 180_000;

export const resolveTimeoutMs = (timeoutMs: number, scale = 1): number =>
  Math.max(1, Math.round(timeoutMs * scale));

const withDeadline = async <T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${label} timed out after ${timeoutMs}ms`)),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

export const runBattery = async (
  adapter: RuntimeAdapter,
  probes: ProbeDefinition[],
  options: RunOptions = {},
): Promise<RuntimeRunResult> => {
  const rows: ProbeRow[] = [];
  const timings: Record<string, number> = {};
  const scale = options.timeoutScale ?? 1;
  const bootTimeoutMs = options.bootTimeoutMs ?? DEFAULT_BOOT_TIMEOUT_MS;

  const bootStart = performance.now();
  try {
    await withDeadline(adapter.boot(), bootTimeoutMs, `${adapter.id} boot`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    timings.bootMs = Math.round(performance.now() - bootStart);
    // Boot failure poisons every probe: report each as unsupported/failed
    // with the same cause instead of silently skipping the runtime.
    for (const probe of probes) {
      rows.push({
        id: probe.id,
        name: probe.name,
        stage: probe.stage,
        description: probe.description,
        cells: {
          [adapter.id]: {
            status: err instanceof UnsupportedError ? "unsupported" : "error",
            note: message,
            attempts: 1,
          },
        } as ProbeRow["cells"],
      });
    }
    return { id: adapter.id, bootMs: timings.bootMs, rows, timings };
  }
  timings.bootMs = Math.round(performance.now() - bootStart);

  const attempt = async (probe: ProbeDefinition): Promise<ProbeCell> => {
    const timeoutMs = resolveTimeoutMs(probe.timeoutMs, scale);
    const start = performance.now();
    const cell: ProbeCell = { status: "pass" };
    try {
      if (probe.fixture) {
        await withDeadline(adapter.mount(probe.fixture), timeoutMs, `${probe.id} fixture`);
      }
      const outcome = await withDeadline(
        probe.run({ adapter, deadlineMs: timeoutMs }),
        timeoutMs,
        `${probe.id} (${probe.name})`,
      );
      cell.durationMs = Math.round(performance.now() - start);
      cell.data = outcome;
      cell.status = "pass";
      return cell;
    } catch (err) {
      cell.durationMs = Math.round(performance.now() - start);
      if (err instanceof UnsupportedError) {
        cell.status = "unsupported";
        cell.note = err.message;
      } else {
        cell.status = "fail";
        cell.note = err instanceof Error ? err.message : String(err);
      }
      return cell;
    }
  };

  for (const probe of probes) {
    const cell = await runProbeWithRetry(probe, attempt);
    if (cell.durationMs !== undefined) timings[probe.id] = cell.durationMs;
    rows.push({
      id: probe.id,
      name: probe.name,
      stage: probe.stage,
      description: probe.description,
      cells: { [adapter.id]: cell } as ProbeRow["cells"],
    });
  }

  await adapter.teardown().catch(() => undefined);
  return { id: adapter.id, bootMs: timings.bootMs, rows, timings };
};
