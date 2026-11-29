/**
 * Probe execution policy — pure decision logic, extracted so it can be unit
 * tested without a browser.
 *
 * Flake policy: every probe gets exactly ONE automatic retry when its first
 * attempt does not pass cleanly. A probe that passes on the retry is
 * recorded as `flaky`, never as a plain `pass` — the capability exists but
 * the measurement is not trustworthy, and the report must say so.
 */
import { UnsupportedError, type ProbeCell, type ProbeDefinition } from "../types.js";

export interface AttemptResult {
  cell: ProbeCell;
}

const classifyError = (err: unknown, durationMs: number): ProbeCell => {
  if (err instanceof UnsupportedError) {
    return { status: "unsupported", durationMs, note: err.message, attempts: 1 };
  }
  return {
    status: "fail",
    durationMs,
    note: err instanceof Error ? err.message : String(err),
    attempts: 1,
  };
};

export interface RunProbeOnce {
  (probe: ProbeDefinition): Promise<ProbeCell>;
}

/**
 * Runs one probe with the retry policy. `runOnce` performs a single attempt
 * (the runner injects its deadline/timing-aware implementation); this
 * function owns the decision of whether to retry and how to classify the
 * combined result.
 */
export const runProbeWithRetry = async (
  probe: ProbeDefinition,
  runOnce: RunProbeOnce,
): Promise<ProbeCell> => {
  let first: ProbeCell;
  try {
    first = await runOnce(probe);
  } catch (err) {
    first = classifyError(err, 0);
  }

  // Unsupported/skip verdicts are capabilities, not flake — never retry them.
  if (first.status === "unsupported" || first.status === "skip") {
    return { ...first, attempts: first.attempts ?? 1 };
  }

  if (first.status === "pass") return { ...first, attempts: 1 };

  // One automatic retry. If the retry passes, the cell is `flaky` — honest
  // middle ground between pass and fail. If it fails again, keep the second
  // failure's detail but preserve the total attempt count.
  let second: ProbeCell;
  try {
    second = await runOnce(probe);
  } catch (err) {
    second = classifyError(err, 0);
  }

  if (second.status === "pass") {
    return {
      status: "flaky",
      durationMs: second.durationMs,
      data: second.data,
      note: first.note ? `passed on retry — first attempt: ${first.note}` : "passed on retry",
      attempts: 2,
    };
  }
  // A second unsupported after a failure means the probe is really
  // unsupported, not flaky — take the more informative verdict.
  if (second.status === "unsupported") return { ...second, attempts: 2 };
  return {
    ...second,
    note: first.note
      ? `${second.note ?? ""} (also failed before retry: ${first.note})`
      : second.note,
    attempts: 2,
  };
};
