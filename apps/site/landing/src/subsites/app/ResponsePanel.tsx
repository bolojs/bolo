/** @jsxImportSource solid-js */
import { createSignal, For, Show } from "solid-js";
import type { ResponseView } from "./request-model";

type Section = "body" | "headers" | "contract";

const statusClass = (status: number) => {
  if (status >= 200 && status < 300) return "text-[var(--success)]";
  if (status >= 400) return "text-[var(--danger)]";
  return "text-muted";
};

const prettySize = (bytes: number) => {
  if (!bytes) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} kB`;
};

export default function ResponsePanel(props: { response: ResponseView; sending: boolean }) {
  const [section, setSection] = createSignal<Section>("body");
  const tab = (id: Section, label: string, count = 0) => (
    <button
      type="button"
      data-response-section={id}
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
    <section data-panel="response" class="flex h-full min-h-0 flex-col overflow-hidden">
      <div class="flex h-10 shrink-0 items-center gap-3 border-b border-border px-3">
        <span class="text-[11px] font-semibold uppercase tracking-wide text-muted">Response</span>
        <span
          data-testid="response-status"
          class={`font-mono text-[12px] font-semibold ${statusClass(props.response.status)}`}
        >
          {props.response.status
            ? `${props.response.status} ${props.response.statusText}`
            : props.sending
              ? "Sending…"
              : "No response"}
        </span>
        <Show when={props.response.status > 0}>
          <span class="font-mono text-[10.5px] text-muted">
            {Math.round(props.response.durationMs)} ms
          </span>
          <span class="font-mono text-[10.5px] text-muted">
            {prettySize(props.response.sizeBytes)}
          </span>
        </Show>
      </div>
      <div class="flex shrink-0 items-center border-b border-border px-2">
        {tab("body", "Body")}
        {tab("headers", "Headers", props.response.headers.length)}
        {tab("contract", "Contract")}
      </div>
      <div class="min-h-0 flex-1 overflow-hidden">
        <Show when={section() === "body"}>
          <pre
            data-testid="response-body"
            class="h-full overflow-auto whitespace-pre-wrap p-3 font-mono text-[12px] leading-5 text-[var(--fg)]"
          >
            {props.response.body ||
              (props.sending
                ? "Waiting for the virtual backend…"
                : "Send a request to inspect the response body.")}
          </pre>
        </Show>
        <Show when={section() === "headers"}>
          <div class="h-full overflow-y-auto">
            <For each={props.response.headers}>
              {([name, value]) => (
                <div class="grid grid-cols-[minmax(110px,0.7fr)_minmax(160px,1.3fr)] border-b border-border font-mono text-[11px]">
                  <span class="px-3 py-1.5 text-muted">{name}</span>
                  <span class="border-l border-border px-3 py-1.5">{value}</span>
                </div>
              )}
            </For>
            <Show when={props.response.headers.length === 0}>
              <div class="grid h-full place-items-center text-[12px] text-muted">
                No response headers yet
              </div>
            </Show>
          </div>
        </Show>
        <Show when={section() === "contract"}>
          <div class="p-3 text-[12px]">
            <Show
              when={props.response.contract.checked}
              fallback={
                <p class="text-muted">
                  JSON responses on known routes are validated automatically.
                </p>
              }
            >
              <p
                data-testid="contract-badge"
                class={
                  props.response.contract.ok ? "text-[var(--success)]" : "text-[var(--danger)]"
                }
              >
                {props.response.contract.ok
                  ? "Response matches the route contract"
                  : `Contract mismatch${props.response.contract.issue ? `: ${props.response.contract.issue}` : ""}`}
              </p>
            </Show>
          </div>
        </Show>
      </div>
    </section>
  );
}
