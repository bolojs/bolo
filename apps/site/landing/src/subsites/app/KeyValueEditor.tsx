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
    <div class="h-full min-h-0 overflow-y-auto p-3" data-testid={props.testId}>
      <div class="overflow-hidden rounded-md border border-base-content/10 bg-base-200/60">
        <div class="grid grid-cols-[24px_minmax(120px,0.8fr)_minmax(160px,1.2fr)_28px] border-b border-base-content/10 text-[10.5px] uppercase tracking-wide text-base-content/40">
          <span />
          <span class="border-l border-base-content/10 px-2 py-1.5">Key</span>
          <span class="border-l border-base-content/10 px-2 py-1.5">Value</span>
          <span class="border-l border-base-content/10" />
        </div>
        <For each={rows()}>
          {(item, index) => (
            <div class="grid grid-cols-[24px_minmax(120px,0.8fr)_minmax(160px,1.2fr)_28px] border-b border-base-content/10 text-[12px]">
              <label class="grid place-items-center">
                <input
                  type="checkbox"
                  checked={item.enabled && Boolean(item.key || item.value)}
                  disabled={!item.key && !item.value}
                  onChange={(e) => props.onChange(index(), "enabled", e.currentTarget.checked)}
                  class="checkbox checkbox-primary checkbox-xs"
                />
              </label>
              <input
                value={item.key}
                placeholder={props.keyPlaceholder}
                spellcheck={false}
                onInput={(e) => props.onChange(index(), "key", e.currentTarget.value)}
                class="input input-ghost input-xs h-8 w-full rounded-none border-l border-base-content/10 bg-transparent px-2 font-mono text-[12px] outline-none placeholder:text-base-content/35 focus:bg-primary/10"
              />
              <input
                value={item.value}
                placeholder={props.valuePlaceholder}
                spellcheck={false}
                onInput={(e) => props.onChange(index(), "value", e.currentTarget.value)}
                class="input input-ghost input-xs h-8 w-full rounded-none border-l border-base-content/10 bg-transparent px-2 font-mono text-[12px] outline-none placeholder:text-base-content/35 focus:bg-primary/10"
              />
              <button
                type="button"
                aria-label="Remove row"
                disabled={!item.key && !item.value}
                onClick={() => props.onRemove(index())}
                class="btn btn-ghost btn-xs h-full min-h-8 rounded-none border-l border-base-content/10 px-1 text-base-content/40 hover:text-error disabled:opacity-20"
              >
                ×
              </button>
            </div>
          )}
        </For>
      </div>
    </div>
  );
}
