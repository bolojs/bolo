/** @jsxImportSource solid-js */
import { createSignal, For, Show } from "solid-js";
import type { ResponseView } from "./request-model";

type Section = "body" | "headers" | "contract";

const statusClass = (status: number) => {
  if (status >= 200 && status < 300) return "text-success";
  if (status >= 400) return "text-error";
  if (status >= 300) return "text-warning";
  return "text-base-content/50";
};

const isJsonBody = (body: string) => {
  const trimmed = body.trim();
  return trimmed.startsWith("{") || trimmed.startsWith("[");
};

const jsonTokens = (body: string) => {
  const pattern =
    /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|(-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)/g;
  const out = [];
  let last = 0;
  for (let match = pattern.exec(body); match; match = pattern.exec(body)) {
    if (match.index > last) out.push(body.slice(last, match.index));
    const text = match[0];
    const className = match[2]
      ? "text-[#f97583]"
      : match[1]
        ? "text-[#a5d6a7]"
        : match[3]
          ? "text-[#d2a8ff]"
          : "text-[#79c0ff]";
    out.push(<span class={className}>{text}</span>);
    last = match.index + text.length;
  }
  if (last < body.length) out.push(body.slice(last));
  return out;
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
      class={`tab h-9 px-3 text-[11.5px] font-medium ${section() === id ? "tab-active text-primary" : "text-base-content/55 hover:text-base-content"}`}
      onClick={() => setSection(id)}
    >
      {label}
      {count > 0 ? <span class="ml-1 text-[10px] text-base-content/45">{count}</span> : null}
    </button>
  );

  return (
    <section data-panel="response" class="flex h-full min-h-0 flex-col overflow-hidden">
      <div class="flex h-11 shrink-0 items-center gap-2 border-b border-base-content/10 bg-base-200/50 px-3">
        <span class="text-[11px] font-semibold uppercase tracking-wide text-base-content/45">
          Response
        </span>
        <span
          data-testid="response-status"
          class={`font-mono text-[12px] font-bold ${statusClass(props.response.status)}`}
        >
          {props.response.status
            ? `${props.response.status} ${props.response.statusText}`
            : props.sending
              ? "Sending…"
              : "No response"}
        </span>
        <Show when={props.response.status > 0}>
          <span class="font-mono text-[10.5px] text-base-content/50">
            {Math.round(props.response.durationMs)} ms
          </span>
          <span class="font-mono text-[10.5px] text-base-content/50">
            {prettySize(props.response.sizeBytes)}
          </span>
        </Show>
      </div>
      <div class="tabs tabs-border flex shrink-0 items-center border-b border-base-content/10 px-2">
        {tab("body", "Body")}
        {tab("headers", "Headers", props.response.headers.length)}
        {tab("contract", "Contract")}
      </div>
      <div class="min-h-0 flex-1 overflow-hidden">
        <Show when={section() === "body"}>
          <pre
            data-testid="response-body"
            class="h-full overflow-auto whitespace-pre-wrap p-3 font-mono text-[12px] leading-5 text-base-content"
          >
            {props.response.body
              ? isJsonBody(props.response.body)
                ? jsonTokens(props.response.body)
                : props.response.body
              : props.sending
                ? "Waiting for the virtual backend…"
                : "Send a request to inspect the response body."}
          </pre>
        </Show>
        <Show when={section() === "headers"}>
          <div class="h-full overflow-y-auto">
            <For each={props.response.headers}>
              {([name, value]) => (
                <div class="grid grid-cols-[minmax(110px,0.7fr)_minmax(160px,1.3fr)] border-b border-base-content/10 font-mono text-[11px]">
                  <span class="px-3 py-1.5 text-base-content/45">{name}</span>
                  <span class="border-l border-base-content/10 px-3 py-1.5">{value}</span>
                </div>
              )}
            </For>
            <Show when={props.response.headers.length === 0}>
              <div class="grid h-full place-items-center text-[12px] text-base-content/45">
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
                <p class="text-base-content/45">
                  JSON responses on known routes are validated automatically.
                </p>
              }
            >
              <p
                data-testid="contract-badge"
                class={props.response.contract.ok ? "text-success" : "text-error"}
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
