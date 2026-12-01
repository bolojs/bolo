/** @jsxImportSource solid-js */
import { createSignal, For, Show } from "solid-js";
import KeyValueEditor from "./KeyValueEditor";
import { methodTone, type RequestDraft } from "./request-model";

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;
type Section = "params" | "headers" | "body";

interface Props {
  draft: RequestDraft;
  sending: boolean;
  disabled: boolean;
  onPatch(patch: Partial<RequestDraft>): void;
  onRowChange(
    section: "params" | "headers",
    index: number,
    field: "key" | "value" | "enabled",
    value: string | boolean,
  ): void;
  onRowRemove(section: "params" | "headers", index: number): void;
  onSend(): void;
  onEditHandler?(): void;
}

export default function RequestEditor(props: Props) {
  const [section, setSection] = createSignal<Section>("params");
  const tabButton = (id: Section, label: string, count = 0) => (
    <button
      type="button"
      data-request-section={id}
      class={`border-b-2 px-3 py-2 text-[11.5px] transition-colors ${
        section() === id
          ? "border-[var(--accent)] text-[var(--fg)]"
          : "border-transparent text-muted hover:text-[var(--fg)]"
      }`}
      onClick={() => setSection(id)}
    >
      {label}
      {count > 0 ? <span class="ml-1 text-[10px] text-muted">{count}</span> : null}
    </button>
  );

  return (
    <section
      data-panel="request"
      class="flex h-full min-h-0 flex-col overflow-hidden"
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
          e.preventDefault();
          props.onSend();
        }
      }}
    >
      <div class="flex h-11 shrink-0 items-center gap-2 border-b border-border px-3">
        <select
          data-testid="method"
          aria-label="HTTP method"
          value={props.draft.method}
          onChange={(e) => props.onPatch({ method: e.currentTarget.value })}
          class={`h-7 rounded border border-border px-2 font-mono text-[11px] font-semibold outline-none ${methodTone(props.draft.method)}`}
        >
          {METHODS.map((method) => (
            <option value={method}>{method}</option>
          ))}
        </select>
        <div class="flex h-7 min-w-0 flex-1 items-center overflow-hidden rounded border border-border bg-[var(--surface)] focus-within:border-[var(--accent)]">
          <span class="hidden shrink-0 border-r border-border px-2 font-mono text-[10.5px] text-muted md:inline">
            virtual:8787
          </span>
          <input
            data-testid="url"
            aria-label="Request path"
            value={props.draft.path}
            onInput={(e) => props.onPatch({ path: e.currentTarget.value })}
            spellcheck={false}
            class="min-w-0 flex-1 bg-transparent px-2 font-mono text-[12px] outline-none"
          />
        </div>
        <button
          type="button"
          data-testid="send"
          disabled={props.disabled || props.sending}
          onClick={props.onSend}
          class="h-7 rounded bg-[var(--accent)] px-4 text-[12px] font-semibold text-white transition-opacity disabled:opacity-45"
        >
          {props.sending ? "Sending…" : "Send"}
        </button>
        <Show when={props.onEditHandler}>
          <button
            type="button"
            data-testid="edit-handler"
            title="Edit the route handler backing this request"
            onClick={() => props.onEditHandler?.()}
            class="h-7 rounded border border-border px-2 text-[11px] text-muted transition-colors hover:text-[var(--fg)]"
          >
            Handler
          </button>
        </Show>
      </div>

      <div class="flex shrink-0 items-center border-b border-border px-2">
        {tabButton("params", "Params", props.draft.params.filter((p) => p.key).length)}
        {tabButton("headers", "Headers", props.draft.headers.filter((h) => h.key).length)}
        {tabButton("body", "Body", props.draft.bodyType === "none" ? 0 : 1)}
        <span class="ml-auto hidden pr-2 text-[10.5px] text-muted lg:inline">Ctrl+Enter sends</span>
      </div>

      <div class="min-h-0 flex-1 overflow-hidden">
        <Show when={section() === "params"}>
          <KeyValueEditor
            rows={props.draft.params}
            keyPlaceholder="query"
            valuePlaceholder="value"
            testId="params-editor"
            onChange={(index, field, value) => props.onRowChange("params", index, field, value)}
            onRemove={(index) => props.onRowRemove("params", index)}
          />
        </Show>
        <Show when={section() === "headers"}>
          <KeyValueEditor
            rows={props.draft.headers}
            keyPlaceholder="header"
            valuePlaceholder="value"
            testId="headers-editor"
            onChange={(index, field, value) => props.onRowChange("headers", index, field, value)}
            onRemove={(index) => props.onRowRemove("headers", index)}
          />
        </Show>
        <Show when={section() === "body"}>
          <div class="flex h-full min-h-0 flex-col">
            <div class="flex h-9 shrink-0 items-center gap-1 border-b border-border px-2">
              <For each={["none", "json", "text"] as const}>
                {(type) => (
                  <button
                    type="button"
                    data-body-type={type}
                    class={`rounded px-2 py-1 text-[11px] capitalize transition-colors ${
                      props.draft.bodyType === type
                        ? "bg-[var(--accent-dim)] text-[var(--fg)]"
                        : "text-muted hover:text-[var(--fg)]"
                    }`}
                    onClick={() => props.onPatch({ bodyType: type })}
                  >
                    {type}
                  </button>
                )}
              </For>
            </div>
            <Show
              when={props.draft.bodyType !== "none"}
              fallback={
                <div class="grid flex-1 place-items-center text-[12px] text-muted">
                  This request does not have a body
                </div>
              }
            >
              <textarea
                data-testid="req-body"
                value={props.draft.body}
                onInput={(e) => props.onPatch({ body: e.currentTarget.value })}
                placeholder={
                  props.draft.bodyType === "json" ? '{\n  "name": "example"\n}' : "Request body"
                }
                spellcheck={false}
                class="min-h-0 flex-1 resize-none bg-transparent p-3 font-mono text-[12px] leading-5 outline-none placeholder:text-muted"
              />
            </Show>
          </div>
        </Show>
      </div>
    </section>
  );
}
