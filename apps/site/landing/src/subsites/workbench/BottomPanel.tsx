/** @jsxImportSource solid-js */
import { For } from "solid-js";
import type { PanelView } from "./types";

interface Props {
  panels: PanelView[];
  activeId: string | null;
  onSelect(id: string): void;
  onCollapse(): void;
}

/** Collapsible bottom panel with desktop-IDE style uppercase panel tabs. */
export default function BottomPanel(props: Props) {
  return (
    <div
      data-panel="bottom"
      class="flex h-full min-h-0 flex-col overflow-hidden bg-[var(--surface)]"
    >
      <div class="flex h-9 shrink-0 items-center gap-1 border-t border-border px-3">
        <For each={props.panels}>
          {(panel) => (
            <button
              type="button"
              data-bottom-tab={panel.id}
              class={`relative px-2 py-1.5 text-[11px] font-medium uppercase tracking-[0.06em] transition-colors ${
                panel.id === props.activeId
                  ? "text-[var(--fg)]"
                  : "text-muted hover:text-[var(--fg)]"
              }`}
              onClick={() => props.onSelect(panel.id)}
            >
              {panel.title}
              {panel.id === props.activeId && (
                <span class="absolute inset-x-2 top-0 h-0.5 bg-[var(--accent)]" />
              )}
            </button>
          )}
        </For>
        <button
          type="button"
          aria-label="Collapse panel"
          title="Collapse panel"
          class="ml-auto rounded px-1.5 py-0.5 text-[13px] leading-none text-muted hover:text-[var(--fg)]"
          onClick={() => props.onCollapse()}
        >
          ▾
        </button>
      </div>
      <div class="relative min-h-0 flex-1 border-t border-border">
        <For each={props.panels}>
          {(panel) => (
            <div
              classList={{
                hidden: panel.id !== props.activeId,
                "flex h-full min-h-0 flex-col": panel.id === props.activeId,
              }}
            >
              {panel.render()}
            </div>
          )}
        </For>
      </div>
    </div>
  );
}
