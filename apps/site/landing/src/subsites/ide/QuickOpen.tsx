/** @jsxImportSource solid-js */
import { createEffect, createSignal, For, Show } from "solid-js";
import { FileGlyphIcon } from "../workbench/icons";

interface Props {
  open: boolean;
  files: string[];
  root: string;
  onClose(): void;
  onOpenFile(path: string): void;
}

const score = (path: string, query: string) => {
  const haystack = path.toLowerCase();
  const needle = query.toLowerCase();
  if (!needle) return 0;
  if (!haystack.includes(needle)) return -1;
  return haystack.indexOf(needle) + (haystack.includes(`/${needle}`) ? 0 : 20);
};

export default function QuickOpen(props: Props) {
  const [query, setQuery] = createSignal("");
  const [selected, setSelected] = createSignal(0);
  let input!: HTMLInputElement;

  const matches = () =>
    props.files
      .map((path) => ({ path, rank: score(path, query()) }))
      .filter((item) => item.rank >= 0)
      .sort((a, b) => a.rank - b.rank || a.path.localeCompare(b.path))
      .slice(0, 30);

  const relative = (path: string) =>
    path.startsWith(`${props.root}/`) ? path.slice(props.root.length + 1) : path;

  const openSelected = () => {
    const item = matches()[selected()] ?? matches()[0];
    if (!item) return;
    props.onOpenFile(item.path);
    props.onClose();
  };

  createEffect(() => {
    if (!props.open) return;
    setQuery("");
    setSelected(0);
    setTimeout(() => input?.focus(), 0);
  });

  return (
    <Show when={props.open}>
      <div class="absolute inset-0 z-50 bg-black/20" data-quick-open onClick={props.onClose}>
        <div
          class="mx-auto mt-[8%] w-[min(620px,80%)] overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--surface)] shadow-2xl"
          onClick={(event) => event.stopPropagation()}
        >
          <input
            ref={input}
            type="text"
            value={query()}
            placeholder="Search files by name"
            aria-label="Quick open file"
            class="h-11 w-full border-0 border-b border-border bg-transparent px-4 text-[13px] text-[var(--fg)] outline-none placeholder:text-muted"
            onInput={(event) => {
              setQuery(event.currentTarget.value);
              setSelected(0);
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") props.onClose();
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setSelected((index) => Math.min(index + 1, matches().length - 1));
              }
              if (event.key === "ArrowUp") {
                event.preventDefault();
                setSelected((index) => Math.max(index - 1, 0));
              }
              if (event.key === "Enter") openSelected();
            }}
          />
          <div class="max-h-80 overflow-auto py-1">
            <For each={matches()}>
              {(item, index) => (
                <button
                  type="button"
                  data-quick-open-file={item.path}
                  class={`flex w-full items-center gap-3 px-4 py-1.5 text-left text-[12.5px] ${
                    index() === selected()
                      ? "bg-[var(--accent-dim)] text-[var(--fg)]"
                      : "text-muted hover:text-[var(--fg)]"
                  }`}
                  onMouseEnter={() => setSelected(index())}
                  onClick={() => {
                    props.onOpenFile(item.path);
                    props.onClose();
                  }}
                >
                  <FileGlyphIcon class="size-4 shrink-0 opacity-70" />
                  <span class="truncate">{relative(item.path)}</span>
                </button>
              )}
            </For>
            <Show when={matches().length === 0}>
              <div class="px-4 py-5 text-center text-[12px] text-muted">No matching files</div>
            </Show>
          </div>
        </div>
      </div>
    </Show>
  );
}
