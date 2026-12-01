/** @jsxImportSource solid-js */
import { For } from "solid-js";
import type { SidebarView } from "./types";

interface Props {
  views: SidebarView[];
  activeId: string | null;
  onSelect(id: string): void;
}

/** Desktop-IDE activity rail: one icon button per sidebar view. */
export default function ActivityRail(props: Props) {
  return (
    <nav
      data-panel="activity-rail"
      aria-label="Activity bar"
      class="flex w-12 shrink-0 flex-col items-center gap-1 border-r border-border bg-[var(--surface)] py-2"
    >
      <For each={props.views}>
        {(view) => (
          <button
            type="button"
            data-activity={view.id}
            title={view.title}
            aria-label={view.title}
            aria-pressed={view.id === props.activeId}
            class={`relative flex size-9 items-center justify-center rounded-md transition-colors ${
              view.id === props.activeId
                ? "text-[var(--fg)]"
                : "text-muted hover:bg-[color-mix(in_srgb,var(--fg)_6%,transparent)] hover:text-[var(--fg)]"
            }`}
            onClick={() => props.onSelect(view.id)}
          >
            {view.id === props.activeId && (
              <span class="absolute left-[-8px] h-6 w-0.5 bg-[var(--fg)]" />
            )}
            {view.icon ?? view.title.slice(0, 1).toUpperCase()}
          </button>
        )}
      </For>
    </nav>
  );
}
