/**
 * Pure scoring/classification logic for the compat harness, extracted so it
 * is unit-testable and mutation-testable (see apps/compat-harness/stryker.conf.json).
 */

export type RunStatus = "pass" | "fail" | "skip" | "partial";

/**
 * Granular feature reporting: a probe may emit `FEATURE <name> pass` /
 * `FEATURE <name> fail` lines for each slice of a package's surface it
 * exercises. Compatibility is then a ratio rather than binary — per the
 * scoring rule, 0% passing is FAIL and anything above zero is at least
 * PARTIAL. Probes without FEATURE lines keep the binary PASS-marker contract.
 */
export interface FeatureTally {
  passed: number;
  total: number;
  names: { name: string; ok: boolean }[];
}

const FEATURE_LINE = /^FEATURE[ \t]+(\S+)[ \t]+(pass|fail)[ \t\r]*$/gim;

export const tallyFeatures = (output: string): FeatureTally | undefined => {
  const names: { name: string; ok: boolean }[] = [];
  for (const match of output.matchAll(FEATURE_LINE)) {
    names.push({ name: match[1], ok: match[2].toLowerCase() === "pass" });
  }
  if (names.length === 0) return undefined;
  return { passed: names.filter((n) => n.ok).length, total: names.length, names };
};

/**
 * Node's test/common `skip()` prints a TAP skip plan and exits 0, so exit 0
 * alone is not enough to distinguish pass from skip.
 */
export const classifyNodeTest = (exitCode: number, output: string): "pass" | "fail" | "skip" => {
  if (exitCode === 0 && /^1\.\.0 # SKIP/m.test(output)) return "skip";
  return exitCode === 0 ? "pass" : "fail";
};

const PASS_MARKER = /^PASS[ \t\r]*$/m;
const SKIP_MARKER = /\bskip\b/i;
/**
 * A pass requires both a clean exit and the explicit PASS marker: exit 0 alone
 * proved nothing under the old esm.sh matrix (falsy probes, swallowed throws).
 * A skip marker classifies a skipped probe regardless of exit code.
 * Feature-emitting probes that neither pass cleanly nor skip are PARTIAL when
 * at least one feature passed — 0% is FAIL, anything else is honest evidence.
 */
export const classifyPackageProbe = (exitCode: number, output: string): RunStatus => {
  if (exitCode === 0 && PASS_MARKER.test(output)) return "pass";
  if (SKIP_MARKER.test(output)) return "skip";
  const tally = tallyFeatures(output);
  if (tally && tally.passed > 0) return "partial";
  return "fail";
};

/** A hang is not a pass either, but only a real non-zero exit counts as correct. */
export const canaryFailedAsExpected = (exitCode: number | "TIMEOUT"): boolean =>
  typeof exitCode === "number" && exitCode !== 0;

export interface CanaryVerdict {
  name: string;
  failedAsExpected: boolean;
}

export const leakedCanaryNames = (results: readonly CanaryVerdict[]): string[] =>
  results.filter((r) => !r.failedAsExpected).map((r) => r.name);
