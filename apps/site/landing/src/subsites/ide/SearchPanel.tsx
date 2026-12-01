/** @jsxImportSource solid-js */
import { createSignal, For, Show } from "solid-js";
import type { VfsBus } from "@bolojs/fs";
import { searchProjectFiles, type ContentSearchResult } from "./project-files";

interface Props {
  vfs: VfsBus;
  root: string;
  files: string[];
  onOpenFile(path: string): void;
}

export default function SearchPanel(props: Props) {
  const [query, setQuery] = createSignal("");
  const [results, setResults] = createSignal<ContentSearchResult[]>([]);
  const [searching, setSearching] = createSignal(false);
  let run = 0;

  const submit = async () => {
    const current = ++run;
    const needle = query().trim();
    if (!needle) {
      setResults([]);
      return;
    }
    setSearching(true);
    const found = await searchProjectFiles(props.vfs, props.files, needle);
    if (current === run) {
      setResults(found);
      setSearching(false);
    }
  };

  const relative = (path: string) =>
    path.startsWith(`${props.root}/`) ? path.slice(props.root.length + 1) : path;

  return (
    <div data-panel="search" class="flex h-full min-h-0 flex-col overflow-hidden">
      <div class="shrink-0 border-b border-border p-2">
        <input
          type="text"
          data-search-input
          value={query()}
          placeholder="Search in files"
          aria-label="Search in files"
          class="w-full rounded border border-border bg-[var(--surface-2)] px-2 py-1.5 text-[12px] text-[var(--fg)] outline-none placeholder:text-muted focus:border-[var(--accent)]"
          onInput={(event) => {
            setQuery(event.currentTarget.value);
            void submit();
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") void submit();
          }}
        />
      </div>
      <div class="min-h-0 flex-1 overflow-auto py-1">
        <For each={results()}>
          {(result) => (
            <button
              type="button"
              data-search-result={`${result.path}:${result.line}`}
              class="flex w-full flex-col gap-0.5 px-3 py-1.5 text-left hover:bg-[color-mix(in_srgb,var(--fg)_5%,transparent)]"
              onClick={() => props.onOpenFile(result.path)}
            >
              <span class="truncate text-[12px] text-[var(--fg)]">
                {relative(result.path)}
                <span class="text-muted">:{result.line}</span>
              </span>
              <span class="truncate font-mono text-[11px] text-muted">{result.text}</span>
            </button>
          )}
        </For>
        <Show when={!searching() && query().trim() && results().length === 0}>
          <div class="px-3 py-4 text-[12px] text-muted">No results</div>
        </Show>
        <Show when={!query().trim()}>
          <div class="px-3 py-4 text-[12px] leading-relaxed text-muted">
            Search across project files. Dependencies and build caches are excluded.
          </div>
        </Show>
      </div>
    </div>
  );
}
