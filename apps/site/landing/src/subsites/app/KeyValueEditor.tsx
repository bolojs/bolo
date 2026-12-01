/** @jsxImportSource solid-js */
import { For } from "solid-js";
import { rowsWithTrailingEmpty, type KeyValueRow } from "./request-model";

interface Props {
  rows: KeyValueRow[];
  keyPlaceholder: string;
  valuePlaceholder: string;
  testId: string;
  onChange(index: number, field: "key" | "value" | "enabled", value: string | boolean): void;
  onRemove(index: number): void;
}

/** Dense Postman/Yaak-style key-value rows; the trailing blank row is UI glue. */
export default function KeyValueEditor(props: Props) {
  const rows = () => rowsWithTrailingEmpty(props.rows);
  return (
    <div class="flex h-full min-h-0 flex-col overflow-y-auto" data-testid={props.testId}>
      <div class="grid grid-cols-[24px_minmax(120px,0.8fr)_minmax(160px,1.2fr)_28px] border-b border-border text-[10.5px] uppercase tracking-wide text-muted">
        <span />
        <span class="border-l border-border px-2 py-1.5">Key</span>
        <span class="border-l border-border px-2 py-1.5">Value</span>
        <span class="border-l border-border" />
      </div>
      <For each={rows()}>
        {(item, index) => (
          <div class="grid grid-cols-[24px_minmax(120px,0.8fr)_minmax(160px,1.2fr)_28px] border-b border-border text-[12px]">
            <label class="grid place-items-center">
              <input
                type="checkbox"
                checked={item.enabled}
                disabled={!item.key && !item.value}
                onChange={(e) => props.onChange(index(), "enabled", e.currentTarget.checked)}
                class="size-3 accent-[var(--accent)]"
              />
            </label>
            <input
              value={item.key}
              placeholder={props.keyPlaceholder}
              spellcheck={false}
              onInput={(e) => props.onChange(index(), "key", e.currentTarget.value)}
              class="border-l border-border bg-transparent px-2 py-1.5 font-mono outline-none placeholder:text-muted focus:bg-[color-mix(in_srgb,var(--accent)_7%,transparent)]"
            />
            <input
              value={item.value}
              placeholder={props.valuePlaceholder}
              spellcheck={false}
              onInput={(e) => props.onChange(index(), "value", e.currentTarget.value)}
              class="border-l border-border bg-transparent px-2 py-1.5 font-mono outline-none placeholder:text-muted focus:bg-[color-mix(in_srgb,var(--accent)_7%,transparent)]"
            />
            <button
              type="button"
              aria-label="Remove row"
              disabled={!item.key && !item.value}
              onClick={() => props.onRemove(index())}
              class="border-l border-border text-muted transition-colors hover:text-[var(--danger)] disabled:opacity-20"
            >
              ×
            </button>
          </div>
        )}
      </For>
    </div>
  );
}
