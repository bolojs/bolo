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
  cells: Record<string, Cell>;
}

export interface ParityLayerProps {
  columns: Column[];
  rows: Row[];
  generatedAt: string | null;
}

/** One source link per runtime column, per the parity.json ux.sources. */
const SOURCE_LINKS: Record<string, { href: string; label: string }> = {
  bolo: {
    href: "https://github.com/bolojs/bolo/tree/main/apps/compat-harness",
    label: "nightly harness in this repo",
  },
  webcontainer: { href: "https://webcontainers.io/api", label: "WebContainers API" },
  almostnode: {
    href: "https://www.npmjs.com/package/almostnode",
    label: "almostnode on npm",
  },
};

const SHORT_LABEL: Record<string, string> = {
  bolo: "bolo",
  webcontainer: "WebContainers",
  almostnode: "almostnode",
};

const LEGEND: Array<{ status: string; label: string }> = [
  { status: "pass", label: "pass" },
  { status: "fail", label: "fail" },
  { status: "unsupported", label: "unsupported" },
  { status: "none", label: "not measured" },
];

/** Runtime layer of the /compat comparison: probe rows x runtime columns. */
export const ParityLayer = ({ columns, rows, generatedAt }: ParityLayerProps) => {
  const byKey = Object.fromEntries(columns.map((c) => [c.key, c]));
  const runtimeKeys = columns.filter((c) => c.measured).map((c) => c.key);

  return (
    <section className="parity-layer" aria-label="Runtime comparison">
      <p className="parity-layer-note">
        The same {rows.length}-probe battery run against {SHORT_LABEL.bolo},{" "}
        {SHORT_LABEL.webcontainer} and {SHORT_LABEL.almostnode}.
        {generatedAt ? ` Run ${new Date(generatedAt).toISOString().slice(0, 10)}.` : ""} This layer
        only shows what each runtime supports; it is not a deep benchmark.
      </p>

      <div className="parity-layer-scroller">
        <table className="parity-layer-grid">
          <thead>
            <tr>
              <th className="parity-layer-rowhead" scope="col">
                Probe
              </th>
              {runtimeKeys.map((key) => {
                const src = SOURCE_LINKS[key];
                return (
                  <th key={key} scope="col" data-runtime={key}>
                    <span className="parity-layer-col-name">{SHORT_LABEL[key] ?? key}</span>
                    <span className="parity-layer-col-version">{byKey[key]?.version}</span>
                    {src && (
                      <a className="parity-layer-col-src" href={src.href} target="_blank" rel="noopener noreferrer">
                        {src.label}
                      </a>
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} className="parity-layer-row">
                <th className="parity-layer-rowhead" scope="row">
                  <span className="parity-layer-probe-id">{row.id}</span>
                  <span className="parity-layer-probe-name">{row.name}</span>
                </th>
                {runtimeKeys.map((key) => {
                  const cell = row.cells[key];
                  if (!cell) {
                    return (
                      <td key={key} className="parity-layer-cell" data-runtime={key} data-status="none">
                        <span className="visually-hidden">not measured</span>
                      </td>
                    );
                  }
                  return (
                    <td
                      key={key}
                      className="parity-layer-cell"
                      data-runtime={key}
                      data-status={cell.status}
                      title={`${SHORT_LABEL[key]}: ${statusLabel(cell.status)}${cell.note ? ` — ${cell.note}` : ""}`}
                    >
                      <span className="visually-hidden">{statusLabel(cell.status)}</span>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="parity-layer-legend" role="list" aria-label="Status legend">
        {LEGEND.map((item) => (
          <span key={item.status} className="parity-layer-legend-item" role="listitem">
            <span
              className="parity-layer-swatch"
              style={
                item.status === "none"
                  ? { background: "var(--status-unknown)" }
                  : { background: STATUS_COLOR[item.status] }
              }
              aria-hidden="true"
            />
            {item.label}
          </span>
        ))}
      </div>
    </section>
  );
};
