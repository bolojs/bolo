import React, { useEffect, useMemo, useRef, useState } from "react";
import { StatusHoverCard } from "./StatusHoverCard";
import { StatusPopup } from "./StatusPopup";
import { STATUS_COLOR, statusLabel } from "../lib/status";
import { latestEntryFor, type LatestMap } from "../lib/latest";

interface TableRow {
  id: string;
  name: string;
  category: string;
  categoryLabel?: string;
}

interface CompatTableProps {
  rows: TableRow[];
  latest: LatestMap;
}

const STUB_LINK = "https://github.com/bolojs/bolo/actions/workflows/compat-harness.yml";
const PAGE_SIZE = 20;

type SortKey = "name" | "status" | "kind" | "category";
type Dir = 1 | -1;

interface TableState {
  q: string;
  status: string;
  kind: string;
  cat: string;
  sort: SortKey;
  dir: Dir;
}

const DEFAULT_STATE: TableState = { q: "", status: "", kind: "", cat: "", sort: "name", dir: 1 };
const SORT_KEYS: SortKey[] = ["name", "status", "kind", "category"];

// Status sort ranks Pass, Partial, then Unsupported/Unknown/Pending, then
// Fail — the same order the issue specifies. Anything unlisted lands in the
// middle bucket with the other "not measured" states.
const STATUS_RANK: Record<string, number> = { pass: 0, partial: 1, flaky: 1, fail: 3 };
const statusRank = (status: string) => STATUS_RANK[status] ?? 2;

// Filter order follows the sort narrative: best first, Fail last.
const STATUS_FILTER_ORDER = ["pass", "partial", "unsupported", "unknown", "pending", "fail"];

const KIND_OPTIONS = [
  { key: "", label: "Node and npm" },
  { key: "npm", label: "npm" },
  { key: "node", label: "Node" },
] as const;

// Prefilled GitHub issue for a missing package/API. No label parameter:
// GitHub only applies labels for people with triage rights.
const reportHref = (name: string) => {
  const body = [
    `**Name:** ${name}`,
    "**Kind:** npm package or Node API",
    "**What you tried to do:** ",
    "",
    "Reported from https://bolojs.dev/compat",
  ].join("\n");
  return `https://github.com/bolojs/bolo/issues/new?${new URLSearchParams({
    title: `compat: add ${name || "<name>"}`,
    body,
  })}`;
};

interface Entry {
  id: string;
  name: string;
  kind: "node" | "npm";
  kindLabel: string;
  category: string;
  categoryLabel: string;
  status: string;
  date: string;
  ciLink: string;
  docsLink: string;
}

const kindFor = (row: TableRow): "node" | "npm" => (row.category === "node-core" ? "node" : "npm");

const TABLE_PARAMS = ["q", "status", "kind", "cat", "sort", "dir"] as const;

function stateFromUrl(): TableState {
  const p = new URLSearchParams(window.location.search);
  const sort = p.get("sort") as SortKey | null;
  return {
    q: p.get("q") ?? "",
    status: p.get("status") ?? "",
    kind: p.get("kind") ?? "",
    cat: p.get("cat") ?? "",
    sort: sort && SORT_KEYS.includes(sort) ? sort : "name",
    dir: p.get("dir") === "desc" ? -1 : 1,
  };
}

function serialize(state: TableState): URLSearchParams {
  const p = new URLSearchParams();
  if (state.q) p.set("q", state.q);
  if (state.status) p.set("status", state.status);
  if (state.kind) p.set("kind", state.kind);
  if (state.cat) p.set("cat", state.cat);
  if (state.sort !== "name" || state.dir === -1) {
    p.set("sort", state.sort);
    p.set("dir", state.dir === 1 ? "asc" : "desc");
  }
  return p;
}

export function CompatTable({ rows, latest }: CompatTableProps) {
  const [state, setState] = useState<TableState>(DEFAULT_STATE);
  const [input, setInput] = useState("");
  const [shown, setShown] = useState(PAGE_SIZE);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const commitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // The island is SSR'd, so the server cannot see the query string. Adopt
  // the URL selection after mount (same pattern as the view toggle).
  useEffect(() => {
    const fromUrl = stateFromUrl();
    setState(fromUrl);
    setInput(fromUrl.q);
  }, []);

  useEffect(() => {
    const onPop = () => {
      const fromUrl = stateFromUrl();
      setState(fromUrl);
      setInput(fromUrl.q);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  // Mirror the table state into the URL. pushState gives back/forward
  // entries; when the change came from popstate or the post-mount URL
  // adoption, the desired query already matches the location, so nothing
  // is pushed. The first run is skipped so the SSR default state cannot
  // strip params before the adoption effect above applies them.
  const firstSync = useRef(true);
  useEffect(() => {
    if (firstSync.current) {
      firstSync.current = false;
      return;
    }
    const desired = serialize(state);
    const current = new URLSearchParams(window.location.search);
    const same = TABLE_PARAMS.every((key) => (current.get(key) ?? "") === (desired.get(key) ?? ""));
    if (same) return;
    const url = new URL(window.location.href);
    for (const key of TABLE_PARAMS) url.searchParams.delete(key);
    for (const [key, value] of desired) url.searchParams.set(key, value);
    window.history.pushState(null, "", url);
  }, [state]);

  const entries = useMemo<Entry[]>(
    () =>
      rows.map((row) => {
        const kind = kindFor(row);
        const info = latestEntryFor(latest, row);
        return {
          id: row.id,
          name: row.name,
          kind,
          kindLabel: kind === "node" ? "Node" : "npm",
          category: row.category,
          categoryLabel: row.categoryLabel ?? row.category,
          status: info?.status ?? "unknown",
          date: info?.date ?? "no run yet",
          ciLink: info?.link ?? STUB_LINK,
          docsLink:
            kind === "node"
              ? `https://nodejs.org/api/${row.name}.html`
              : `https://www.npmjs.com/package/${row.name}`,
        };
      }),
    [rows, latest],
  );

  // packages.json's categories list is incomplete (utilities/validation rows
  // carry their own labels), so derive the filter options from the rows.
  const categoryOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const row of rows) {
      if (!seen.has(row.category)) {
        seen.set(row.category, row.categoryLabel ?? row.category);
      }
    }
    return [...seen.entries()].map(([key, label]) => ({ key, label }));
  }, [rows]);

  const statusCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const e of entries) counts.set(e.status, (counts.get(e.status) ?? 0) + 1);
    return counts;
  }, [entries]);

  const kindCounts = useMemo(() => {
    const counts = { npm: 0, node: 0 };
    for (const e of entries) counts[e.kind] += 1;
    return counts;
  }, [entries]);

  const sorted = useMemo(() => {
    const term = state.q.trim().toLowerCase();
    const matches = entries.filter((e) => {
      if (term && !e.name.toLowerCase().includes(term)) return false;
      if (state.status && e.status !== state.status) return false;
      if (state.kind && e.kind !== state.kind) return false;
      if (state.cat && e.category !== state.cat) return false;
      return true;
    });
    const primary = (a: Entry, b: Entry): number => {
      switch (state.sort) {
        case "status":
          return statusRank(a.status) - statusRank(b.status);
        case "kind":
          return a.kindLabel.localeCompare(b.kindLabel);
        case "category":
          return a.categoryLabel.localeCompare(b.categoryLabel);
        default:
          return a.name.localeCompare(b.name);
      }
    };
    return [...matches].sort((a, b) => state.dir * primary(a, b) || a.name.localeCompare(b.name));
  }, [entries, state]);

  const visible = sorted.slice(0, shown);
  const hiddenCount = sorted.length - visible.length;

  const term = state.q.trim();
  const termLower = term.toLowerCase();
  const exactMatch = termLower !== "" && entries.some((e) => e.name.toLowerCase() === termLower);
  // Name matches before the status/kind/category filters — used to tell
  // "no such check" apart from "exists but hidden by a filter".
  const unfilteredNameMatches =
    termLower === "" ? [] : entries.filter((e) => e.name.toLowerCase().includes(termLower));

  const patch = (next: Partial<TableState>) => {
    setState((prev) => ({ ...prev, ...next }));
    setShown(PAGE_SIZE);
  };

  const clearFilters = () => patch({ status: "", kind: "", cat: "" });

  const activeFilterCount = [state.status, state.kind, state.cat].filter(Boolean).length;

  const hiddenStatusLabel = statusLabel(unfilteredNameMatches[0]?.status ?? "unknown").replace(
    /^./,
    (c) => c.toUpperCase(),
  );

  const onSearchInput = (value: string) => {
    setInput(value);
    if (commitTimer.current) clearTimeout(commitTimer.current);
    commitTimer.current = setTimeout(() => patch({ q: value }), 300);
  };

  const commitSearch = () => {
    if (commitTimer.current) clearTimeout(commitTimer.current);
    patch({ q: input });
  };

  const resetAll = () => {
    if (commitTimer.current) clearTimeout(commitTimer.current);
    setInput("");
    setState(DEFAULT_STATE);
    setShown(PAGE_SIZE);
  };

  const sortBy = (key: SortKey) =>
    patch({ sort: key, dir: state.sort === key ? (-state.dir as Dir) : 1 });

  const ariaSort = (key: SortKey) =>
    state.sort === key ? (state.dir === 1 ? "ascending" : "descending") : undefined;

  // "/" focuses the search input from anywhere on the page.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const active = document.activeElement;
      const typing =
        active instanceof HTMLInputElement ||
        active instanceof HTMLTextAreaElement ||
        (active instanceof HTMLElement && active.isContentEditable);
      if (e.key === "/" && !typing) {
        e.preventDefault();
        document.getElementById("compat-table-search")?.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  const countText =
    (sorted.length === entries.length
      ? `${entries.length} checks`
      : `${sorted.length} of ${entries.length} checks`) +
    (state.sort === "name" && state.dir === 1
      ? " · A to Z, npm packages and Node APIs together"
      : "");

  const renderRow = (entry: Entry) => (
    <tr key={entry.id} data-name={entry.name} data-status={entry.status}>
      <td className="compat-table-name-cell">
        <StatusHoverCard
          className="compat-table-name"
          ariaLabel={`${entry.name} — ${entry.categoryLabel} — ${statusLabel(entry.status)}`}
          dataName={entry.name}
          dataCategory={entry.category}
          popup={
            <StatusPopup
              name={entry.name}
              status={entry.status}
              categoryLabel={entry.categoryLabel}
              date={entry.date}
              link={entry.ciLink}
            />
          }
        >
          <span className="compat-table-name-text">
            <span
              className="compat-table-dot"
              style={{ background: STATUS_COLOR[entry.status] ?? STATUS_COLOR.unknown }}
              aria-hidden="true"
            />
            {entry.name}
          </span>
          <span className="compat-table-name-sub">
            {entry.kindLabel} · {entry.categoryLabel}
          </span>
        </StatusHoverCard>
      </td>
      <td className="compat-table-status">
        <span
          className="compat-table-dot"
          style={{ background: STATUS_COLOR[entry.status] ?? STATUS_COLOR.unknown }}
          aria-hidden="true"
        />
        {statusLabel(entry.status)}
      </td>
      <td className="compat-table-col-kind">{entry.kindLabel}</td>
      <td className="compat-table-col-cat">{entry.categoryLabel}</td>
      <td className="compat-table-sources">
        <a
          href={entry.ciLink}
          target="_blank"
          rel="noopener"
          aria-label={`CI run for ${entry.name}`}
        >
          CI run
        </a>
        <span className="compat-table-sources-sep" aria-hidden="true">
          ·
        </span>
        <a
          href={entry.docsLink}
          target="_blank"
          rel="noopener"
          aria-label={`${entry.kind === "node" ? "Node.js docs" : "npm"} page for ${entry.name}`}
        >
          {entry.kindLabel}
        </a>
      </td>
    </tr>
  );

  return (
    <section className="compat-table" aria-label="All checks">
      <h2 className="compat-table-heading">All checks</h2>
      <p className="compat-table-count" role="status">
        {countText}
      </p>

      <form
        className="compat-table-filters"
        onSubmit={(e) => e.preventDefault()}
        onReset={resetAll}
      >
        <label className="compat-table-field compat-table-field--search">
          <span className="compat-table-label">Search</span>
          <input
            id="compat-table-search"
            type="search"
            autoComplete="off"
            placeholder="Package or Node module"
            aria-label="Search packages and Node modules"
            value={input}
            onChange={(e) => onSearchInput(e.target.value)}
            onBlur={commitSearch}
            onKeyDown={(e) => {
              if (e.key === "Enter") commitSearch();
            }}
          />
        </label>
        <button
          type="button"
          className="compat-table-filters-toggle"
          aria-expanded={filtersOpen}
          aria-controls="compat-table-extra-filters"
          onClick={() => setFiltersOpen((open) => !open)}
        >
          Filters
          {activeFilterCount > 0 && (
            <span className="compat-table-filters-count">{activeFilterCount}</span>
          )}
        </button>
        <div
          id="compat-table-extra-filters"
          className={`compat-table-filters-extra${filtersOpen ? " compat-table-filters-extra--open" : ""}`}
        >
          <label className="compat-table-field">
            <span className="compat-table-label">Status</span>
            <select
              value={state.status}
              onChange={(e) => patch({ status: e.target.value })}
              aria-label="Filter by status"
            >
              <option value="">Any status</option>
              {STATUS_FILTER_ORDER.map((status) => (
                <option key={status} value={status}>
                  {statusLabel(status)} ({statusCounts.get(status) ?? 0})
                </option>
              ))}
            </select>
          </label>
          <label className="compat-table-field">
            <span className="compat-table-label">Kind</span>
            <select
              value={state.kind}
              onChange={(e) => patch({ kind: e.target.value })}
              aria-label="Filter by kind"
            >
              {KIND_OPTIONS.map((kind) => (
                <option key={kind.key} value={kind.key}>
                  {kind.key === ""
                    ? kind.label
                    : `${kind.label} (${kindCounts[kind.key as "npm" | "node"]})`}
                </option>
              ))}
            </select>
          </label>
          <label className="compat-table-field">
            <span className="compat-table-label">Category</span>
            <select
              value={state.cat}
              onChange={(e) => patch({ cat: e.target.value })}
              aria-label="Filter by category"
            >
              <option value="">All categories</option>
              {categoryOptions.map((cat) => (
                <option key={cat.key} value={cat.key}>
                  {cat.label}
                </option>
              ))}
            </select>
          </label>
          <button type="reset" className="compat-table-reset">
            Reset
          </button>
        </div>
      </form>

      <div className="compat-table-scroll">
        <table className="compat-table-grid">
          <colgroup>
            <col className="compat-table-col-name" />
            <col className="compat-table-col-status" />
            <col className="compat-table-col-kind" />
            <col className="compat-table-col-cat" />
            <col className="compat-table-col-sources" />
          </colgroup>
          <thead>
            <tr>
              <th aria-sort={ariaSort("name")}>
                <button type="button" onClick={() => sortBy("name")}>
                  Package
                </button>
              </th>
              <th aria-sort={ariaSort("status")}>
                <button type="button" onClick={() => sortBy("status")}>
                  Status
                </button>
              </th>
              <th className="compat-table-col-kind" aria-sort={ariaSort("kind")}>
                <button type="button" onClick={() => sortBy("kind")}>
                  Kind
                </button>
              </th>
              <th className="compat-table-col-cat" aria-sort={ariaSort("category")}>
                <button type="button" onClick={() => sortBy("category")}>
                  Category
                </button>
              </th>
              <th className="compat-table-col-sources">Sources</th>
            </tr>
          </thead>
          <tbody>
            {visible.map(renderRow)}
            {sorted.length === 0 ? (
              unfilteredNameMatches.length > 0 ? (
                <tr className="compat-table-empty">
                  <td colSpan={5}>
                    &quot;{term}&quot; has a check ({hiddenStatusLabel}), hidden by the current
                    filters.{" "}
                    <button
                      type="button"
                      className="compat-table-inline-btn"
                      onClick={clearFilters}
                    >
                      Clear filters
                    </button>
                  </td>
                </tr>
              ) : termLower !== "" ? (
                <tr className="compat-table-empty compat-table-empty--report">
                  <td colSpan={5}>
                    <strong>No check for &quot;{term}&quot; yet.</strong>
                    <br />
                    <a
                      className="compat-table-report-go"
                      href={reportHref(term)}
                      target="_blank"
                      rel="noopener"
                    >
                      Report &quot;{term}&quot; as missing
                    </a>
                    <span className="compat-table-report-note">
                      Opens a prefilled GitHub issue.
                    </span>
                  </td>
                </tr>
              ) : (
                <tr className="compat-table-empty">
                  <td colSpan={5}>
                    No checks match.{" "}
                    <button type="button" className="compat-table-inline-btn" onClick={resetAll}>
                      Reset the filters
                    </button>
                  </td>
                </tr>
              )
            ) : (
              <tr className="compat-table-report">
                <td colSpan={5}>
                  {termLower !== "" && !exactMatch ? (
                    <>
                      None of these is &quot;{term}&quot;?{" "}
                      <a href={reportHref(term)} target="_blank" rel="noopener">
                        Report it as missing
                      </a>
                    </>
                  ) : (
                    <>
                      Don&apos;t see yours?{" "}
                      <a href={reportHref("")} target="_blank" rel="noopener">
                        Report a missing package or Node API
                      </a>
                    </>
                  )}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {sorted.length > 0 && (
        <div className="compat-table-more">
          <span>
            Showing {visible.length} of {sorted.length}
          </span>
          {hiddenCount > 0 && (
            <>
              <button
                type="button"
                className="compat-table-more-btn"
                onClick={() => setShown((n) => n + PAGE_SIZE)}
              >
                Show {Math.min(PAGE_SIZE, hiddenCount)} more
              </button>
              <button
                type="button"
                className="compat-table-more-btn"
                onClick={() => setShown(sorted.length)}
              >
                Show all {sorted.length}
              </button>
            </>
          )}
        </div>
      )}
    </section>
  );
}
