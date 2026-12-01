/** @jsxImportSource solid-js */
import { For, Show } from "solid-js";
import type { WorkbenchTab } from "./types";
import { BrowserIcon, CloseIcon, FileGlyphIcon } from "./icons";

interface Props {
  tabs: WorkbenchTab[];
  activeId: string | null;
  onActivate(id: string): void;
  onClose(id: string): void;
}

const iconFor = (tab: WorkbenchTab) =>
  tab.kind === "preview" ? <BrowserIcon class="size-3.5" /> : <FileGlyphIcon class="size-3.5" />;

/** Dense desktop-IDE tab strip with pinned-body active tabs and live dirty state. */
export default function TabStrip(props: Props) {
  const isDirty = (tab: WorkbenchTab) =>
    typeof tab.dirty === "function" ? tab.dirty() : tab.dirty === true;

  return (
    <div
      data-panel="workbench-tabs"
      role="tablist"
      class="flex h-9 shrink-0 items-stretch overflow-x-auto border-b border-border bg-[var(--surface)]"
    >
      <For each={props.tabs}>
        {(tab) => {
          const active = () => tab.id === props.activeId;
          return (
            <div
              data-tab={tab.id}
              class={`group/tab relative flex min-w-28 max-w-48 shrink-0 items-center border-r border-border pl-3 pr-1 ${
                active()
                  ? "bg-[var(--surface-2)] text-[var(--fg)]"
                  : "bg-[var(--surface)] text-muted hover:bg-[color-mix(in_srgb,var(--fg)_4%,transparent)] hover:text-[var(--fg)]"
              }`}
              onAuxClick={(event) => {
                if (event.button === 1 && tab.closable !== false) props.onClose(tab.id);
              }}
            >
              <Show when={active()}>
                <span class="absolute inset-x-0 top-0 h-0.5 bg-[var(--accent)]" />
              </Show>
              <button
                type="button"
                role="tab"
                aria-selected={active()}
                class="flex min-w-0 flex-1 items-center gap-2 py-2 text-left text-[12px]"
                onClick={() => props.onActivate(tab.id)}
              >
                <span class={active() ? "text-[var(--accent)]" : "text-muted"}>{iconFor(tab)}</span>
                <span class="truncate">{tab.title}</span>
              </button>
              <Show when={isDirty(tab)}>
                <span
                  data-dirty
                  title="Unsaved changes"
                  class="size-2 shrink-0 rounded-full bg-[var(--fg)]"
                />
              </Show>
              <Show when={tab.closable !== false}>
                <button
                  type="button"
                  aria-label={`Close ${tab.title}`}
                  class={`ml-1 flex size-5 shrink-0 items-center justify-center rounded text-muted transition-opacity hover:bg-[color-mix(in_srgb,var(--fg)_10%,transparent)] hover:text-[var(--fg)] ${
                    isDirty(tab) ? "opacity-0 group-hover/tab:opacity-100" : "opacity-70"
                  }`}
                  onClick={() => props.onClose(tab.id)}
                >
                  <CloseIcon class="size-3" />
                </button>
              </Show>
            </div>
          );
        }}
      </For>
    </div>
  );
}
