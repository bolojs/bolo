import data from "../data/packages.json";
import latestData from "../data/latest.json";
import parityData from "../data/parity.json";
import { latestEntryFor, type LatestMap } from "./latest";

// ponytail: packages.json cells are inferred as a literal-keyed object, but
// col.key is a runtime string keyed off the same columns — cast to a record.
type CellMap = Record<string, { status: string; note: string }>;

export interface CategorySummary {
  key: string;
  label: string;
  total: number;
  pass: number;
  partial: number;
  fail: number;
}

const measuredColumns = data.columns.filter((col) => col.measured);

// The headline counts one check per row from latest.json — the same source
// the heatmap ratios and the listing table read — not per-cell statuses
// from packages.json, which measure a different thing.
export function getHeadlineStat() {
  const latest = latestData as LatestMap;
  const total = data.rows.length;
  let supported = 0;
  for (const row of data.rows) {
    if (latestEntryFor(latest, row)?.status === "pass") supported += 1;
  }
  return {
    supported,
    total,
    percent: total === 0 ? 0 : Math.round((supported / total) * 100),
  };
}

export function getCategorySummaries(): CategorySummary[] {
  return data.categories.map((cat): CategorySummary => {
    const rows = data.rows.filter((r) => r.category === cat.key);
    let pass = 0;
    let partial = 0;
    let fail = 0;
    for (const row of rows) {
      for (const col of measuredColumns) {
        const status = (row.cells as CellMap)[col.key]?.status;
        if (status === "pass") pass += 1;
        else if (status === "partial") partial += 1;
        else if (status === "fail") fail += 1;
      }
    }
    return { key: cat.key, label: cat.label, total: rows.length, pass, partial, fail };
  });
}

export function getPackageCount() {
  return data.rows.length;
}

export function getGeneratedAt() {
  return data.meta.generatedAt;
}

export function getValidated() {
  return data.meta.validated === true;
}

// "Last updated" is per view and comes only from JSON the nightly workflow
// commits — never packages.json meta.generatedAt and never the build time.
// - bolo view: the CI run date stamped into latest.json by build-data.js,
//   which derives it from the results files' generatedAt.
// - other runtimes: parity.json meta.generatedAt (the parity harness run).
export function getLastUpdatedBolo(): string | null {
  const dates: string[] = [];
  for (const entry of Object.values(latestData as LatestMap)) {
    if (entry?.date) dates.push(entry.date.slice(0, 10));
  }
  if (dates.length === 0) return null;
  return dates.sort().at(-1) ?? null;
}

export function getLastUpdatedRuntimes(): string | null {
  const generatedAt = (parityData as { meta?: { generatedAt?: string } }).meta?.generatedAt;
  return generatedAt ? generatedAt.slice(0, 10) : null;
}
