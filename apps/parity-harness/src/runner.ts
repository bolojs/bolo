/**
 * Probe runner — executes the probe battery against one runtime adapter and
 * produces one cell per probe. Timing is measured per probe; unsupported is a
 * first-class state, distinct from fail.
 */
import type { ProbeCell, ProbeDefinition, ProbeRow, RuntimeAdapter, RuntimeId } from "./types.js";
import { UnsupportedError } from "./types.js";

export interface RuntimeRunResult {
  id: RuntimeId;
  bootMs: number;
  rows: ProbeRow[];
  timings: Record<string, number>;
}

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
): Promise<RuntimeRunResult> => {
  const rows: ProbeRow[] = [];
  const timings: Record<string, number> = {};

  const bootStart = performance.now();
  try {
    await withDeadline(adapter.boot(), 180_000, `${adapter.id} boot`);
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
          },
        } as ProbeRow["cells"],
      });
    }
    return { id: adapter.id, bootMs: timings.bootMs, rows, timings };
  }
  timings.bootMs = Math.round(performance.now() - bootStart);

  for (const probe of probes) {
    const cell: ProbeCell = { status: "pass" };
    const start = performance.now();
    try {
      if (probe.fixture) {
        await withDeadline(adapter.mount(probe.fixture), probe.timeoutMs, `${probe.id} fixture`);
      }
      const outcome = await withDeadline(
        probe.run({ adapter, deadlineMs: probe.timeoutMs }),
        probe.timeoutMs,
        `${probe.id} (${probe.name})`,
      );
      cell.durationMs = Math.round(performance.now() - start);
      cell.data = outcome;
      cell.status = "pass";
      timings[probe.id] = cell.durationMs;
    } catch (err) {
      cell.durationMs = Math.round(performance.now() - start);
      if (err instanceof UnsupportedError) {
        cell.status = "unsupported";
        cell.note = err.message;
      } else {
        cell.status = "fail";
        cell.note = err instanceof Error ? err.message : String(err);
      }
    }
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
