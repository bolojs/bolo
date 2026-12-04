import React from "react";
import { StatusHoverCard } from "./StatusHoverCard";
import { STATUS_COLOR, statusLabel } from "../lib/status";

interface Cell {
  status: string;
  durationMs?: number;
  note?: string;
  attempts?: number;
}

interface Column {
  key: string;
  label: string;
  version: string;
  measured: boolean;
}

interface Row {
  id: string;
  name: string;
  stage: string;
  description?: string;
  cells: Record<string, Cell>;
}

export interface RuntimeHeatmapProps {
  columns: Column[];
  rows: Row[];
}

const SHORT_LABEL: Record<string, string> = {
  bolo: "bolo",
  webcontainer: "WebContainers",
  almostnode: "almostnode",
};

/** One source link per runtime section, restored from the old ParityLayer. */
const SOURCE_LINKS: Record<string, { href: string; label: string }> = {
  bolo: { href: "https://bolojs.dev/docs/compat/", label: "docs" },
  webcontainer: { href: "https://webcontainers.io/api", label: "WebContainers API" },
  almostnode: { href: "https://www.npmjs.com/package/almostnode", label: "npm" },
};

/**
 * "Other runtimes" view: the same micro-heatmap language as the bolo
 * package grid, one section per runtime, one cell per parity probe.
 */
export const RuntimeHeatmap = ({ columns, rows }: RuntimeHeatmapProps) => {
  const runtimes = columns.filter((c) => c.measured);

  return (
    <div className="heat-calendar runtime-heatmap" aria-label="Runtime parity status grid">
      {runtimes.map((runtime, ri) => {
        const label = SHORT_LABEL[runtime.key] ?? runtime.label;
        const source = SOURCE_LINKS[runtime.key];
        const pass = rows.filter((r) => r.cells[runtime.key]?.status === "pass").length;
        return (
          <section key={runtime.key} className="heat-calendar-category" data-runtime={runtime.key}>
            <h3 className="heat-calendar-heading">
              {label}
              <span className="heat-calendar-ratio">
                {pass}/{rows.length} supported
              </span>
              {runtime.version && <span className="heat-calendar-version">{runtime.version}</span>}
              {source && (
                <a
                  className="heat-calendar-link"
                  href={source.href}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {source.label}
                </a>
              )}
            </h3>
            <div className="heat-calendar-grid">
              {rows.map((probe, pi) => {
                const cell = probe.cells[runtime.key];
                const status = cell?.status ?? "none";
                const ariaLabel = `${probe.id} ${probe.name} — ${label}: ${statusLabel(status)}`;
                return (
                  <StatusHoverCard
                    key={probe.id}
                    className="heat-calendar-package"
                    side="bottom"
                    ariaLabel={ariaLabel}
                    dataName={probe.name}
                    popup={
                      <>
                        <div className="hover-card-header">
                          <span className="hover-card-name">{probe.name}</span>
                          <span className={`hover-card-badge status-${status}`}>
                            {statusLabel(status)}
                          </span>
                        </div>
                        <div className="hover-card-category">
                          {probe.id} — {label}
                        </div>
                        {probe.description && (
                          <div className="runtime-probe-desc">{probe.description}</div>
                        )}
                        {cell?.note && <div className="hover-card-note">{cell.note}</div>}
                      </>
                    }
                  >
                    <span
                      className="heat-calendar-cell"
                      style={{
                        backgroundColor: STATUS_COLOR[status] ?? STATUS_COLOR.unknown,
                        animationDelay: `${Math.min((ri * rows.length + pi) * 4, 200)}ms`,
                      }}
                    />
                  </StatusHoverCard>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
};
