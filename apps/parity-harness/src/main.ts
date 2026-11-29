/**
 * Harness page entry — runs the probe battery against all three runtimes and
 * renders the parity matrix plus the UX comparison section. Design polish is
 * explicitly out of scope; the table is the deliverable.
 */
import type { RuntimeAdapter } from "./types.js";
import type { RuntimeRunResult } from "./runner.js";
import {
  createBoloAdapter,
  createWebContainerAdapter,
  createAlmostnodeAdapter,
} from "./adapters/index.js";
import { runBattery } from "./runner.js";
import { buildReport, uxMatrixData } from "./report.js";
import { PROBES } from "./probes/battery.js";

declare global {
  // eslint-disable-next-line no-var
  var __preferLocalBundler: boolean | undefined;
  interface Window {
    __parityHarness: {
      runAll(): Promise<void>;
      getReport(): unknown;
    };
  }
}

// Load rolldown/browser + oxc-transform same-origin from this app's dev
// server instead of esm.sh — the CDN-hosted rolldown panics in real browsers
// (cross-origin classic worker). Mirrors apps/compat-harness.
globalThis.__preferLocalBundler = true;

const statusEl = document.getElementById("status");
const matrixEl = document.getElementById("matrix");
const uxEl = document.getElementById("ux");
const runBtn = document.getElementById("runBtn") as HTMLButtonElement | null;

const setStatus = (text: string): void => {
  if (statusEl) statusEl.textContent = text;
};

let lastReport: unknown = null;

const renderMatrix = (): void => {
  if (!matrixEl || !lastReport) return;
  const report = lastReport as {
    columns: { key: string; label: string; measured: boolean }[];
    rows: {
      id: string;
      name: string;
      stage: string;
      cells: Record<string, { status: string; durationMs?: number; note?: string }>;
    }[];
    timings: Record<string, Record<string, number>>;
  };
  const head = `<tr><th>probe</th>${report.columns
    .map((c) => `<th>${c.label}${c.measured ? "" : " (not run)"}</th>`)
    .join("")}</tr>`;
  const body = report.rows
    .map((row) => {
      const cells = report.columns
        .map((c) => {
          const cell = row.cells[c.key];
          if (!cell) return `<td class="skip">—</td>`;
          const time = cell.durationMs !== undefined ? ` (${cell.durationMs}ms)` : "";
          const note = cell.note ? `<br><small>${escapeHtml(cell.note)}</small>` : "";
          return `<td class="${cell.status}">${cell.status}${time}${note}</td>`;
        })
        .join("");
      return `<tr><td><strong>${row.id}</strong><br><small>${escapeHtml(row.name)}</small></td>${cells}</tr>`;
    })
    .join("");
  const timings = Object.entries(report.timings)
    .map(
      ([runtime, t]) =>
        `<div><strong>${runtime}</strong>: boot ${t.bootMs ?? "?"}ms — ` +
        Object.entries(t)
          .filter(([k]) => k !== "bootMs")
          .map(([k, v]) => `${k}=${v}ms`)
          .join(", ") +
        `</div>`,
    )
    .join("");
  matrixEl.innerHTML = `<table>${head}${body}</table><h3>timings</h3>${timings}`;
};

const escapeHtml = (s: string): string =>
  s.replace(
    /[&<>"]/g,
    (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch] ?? ch,
  );

const renderUx = (): void => {
  if (!uxEl) return;
  const m = uxMatrixData as {
    embedderRequirements: Record<
      string,
      { label: string; license: string; headersRequired: string[]; notes: string }
    >;
    useCases: {
      id: string;
      pattern: string;
      stepsToRunning: Record<string, number>;
      capabilityDeltas: Record<string, string[]>;
    }[];
    summary: { boloWins: string[]; boloLoses: string[]; unresolved: string[] };
  };
  const reqRows = Object.values(m.embedderRequirements)
    .map(
      (r) =>
        `<tr><td>${r.label}</td><td>${r.license}</td><td>${r.headersRequired.join("<br>")}</td></tr>`,
    )
    .join("");
  const cases = m.useCases
    .map(
      (c) =>
        `<details><summary><strong>${c.pattern}</strong> — steps: ${Object.entries(c.stepsToRunning)
          .map(([k, v]) => `${k}=${v}`)
          .join(", ")}</summary>${Object.entries(c.capabilityDeltas)
          .map(
            ([k, items]) =>
              `<div class="${k}"><em>${k}</em><ul>${items.map((i) => `<li>${i}</li>`).join("")}</ul></div>`,
          )
          .join("")}</details>`,
    )
    .join("");
  const summary = `<h3>honest summary</h3><div class="boloWins"><em>where bolo wins</em><ul>${m.summary.boloWins
    .map((i) => `<li>${i}</li>`)
    .join("")}</ul></div><div class="boloLoses"><em>where bolo loses</em><ul>${m.summary.boloLoses
    .map((i) => `<li>${i}</li>`)
    .join(
      "",
    )}</ul></div><div class="unresolved"><em>unverified / unresolved</em><ul>${m.summary.unresolved
    .map((i) => `<li>${i}</li>`)
    .join("")}</ul></div>`;
  uxEl.innerHTML = `<h2>UX comparison</h2><table><tr><th>runtime</th><th>license</th><th>required headers</th></tr>${reqRows}</table><h3>use cases</h3>${cases}${summary}`;
};

const runOne = async (factory: () => RuntimeAdapter): Promise<RuntimeRunResult> => {
  const adapter = factory();
  return runBattery(adapter, PROBES);
};

window.__parityHarness = {
  runAll: async () => {
    setStatus("running...");
    const runs = [];
    for (const factory of [createBoloAdapter, createWebContainerAdapter, createAlmostnodeAdapter]) {
      const name = factory().id;
      setStatus(`running ${name}...`);
      try {
        runs.push(await runOne(factory));
      } catch (err) {
        setStatus(`${name} crashed: ${err instanceof Error ? err.message : String(err)}`);
        console.error(`parity: ${name} run crashed`, err);
      }
    }
    lastReport = buildReport(runs);
    renderMatrix();
    renderUx();
    setStatus(`done — ${runs.length}/3 runtimes measured`);
  },
  getReport: () => lastReport,
};

runBtn?.addEventListener("click", () => {
  void window.__parityHarness.runAll();
});

renderUx();
setStatus("idle — press Run battery, or call window.__parityHarness.runAll()");
