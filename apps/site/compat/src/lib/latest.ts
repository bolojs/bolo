// Helpers for latest.json lookups. Kept free of JSON imports so client
// components can use them without bundling the data files.

export interface LatestEntry {
  status: string;
  date: string;
  link: string;
}

export type LatestMap = Record<string, LatestEntry>;

// Package names differ between packages.json and latest.json
// (sha-js vs sha.js, child-process vs child_process, perf-hooks vs
// perf_hooks). latest.json is keyed by id, but normalize both sides so a
// name-style key still resolves — keeps supported counts consistent.
const normalizeKey = (s: string) => s.toLowerCase().replace(/[._\s]+/g, "-");

export function latestEntryFor(
  latest: LatestMap,
  row: { id: string; name?: string },
): LatestEntry | undefined {
  return (
    latest[row.id] ??
    latest[normalizeKey(row.id)] ??
    (row.name ? latest[normalizeKey(row.name)] : undefined)
  );
}

// "Supported" means a pass — partial/flaky do not count.
export function countPass<T extends { id: string; name?: string }>(
  rows: T[],
  latest: LatestMap,
): number {
  let pass = 0;
  for (const row of rows) {
    if (latestEntryFor(latest, row)?.status === "pass") pass += 1;
  }
  return pass;
}
