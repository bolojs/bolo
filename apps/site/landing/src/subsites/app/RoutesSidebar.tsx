/** @jsxImportSource solid-js */
import { For } from "solid-js";
import type { RouteSummary } from "./backend";
import { methodTone, type RequestDraft } from "./request-model";

interface Props {
  routes: RouteSummary[];
  activeRequestFile: string | undefined;
  activeRequestId: string | undefined;
  activeCodePath: string | null;
  draftRequests: RequestDraft[];
  onSelect(route: RouteSummary): void;
  onSelectDraft(draft: RequestDraft): void;
  onOpenCode(route: RouteSummary): void;
  onNewRequest(): void;
  onReset(): void;
}

export default function RoutesSidebar(props: Props) {
  return (
    <div data-panel="routes" class="flex h-full min-h-0 flex-col overflow-hidden">
      <div class="flex h-9 shrink-0 items-center justify-between border-b border-base-content/10 px-3">
        <span class="text-[11px] font-semibold uppercase tracking-wide text-base-content/45">
          Starter API
        </span>
        <button
          type="button"
          data-testid="new-request"
          title="New draft request"
          onClick={props.onNewRequest}
          class="btn btn-primary btn-xs h-6 min-h-6 rounded-md px-2 font-semibold shadow-none"
        >
          + New
        </button>
      </div>
      <div class="min-h-0 flex-1 overflow-y-auto py-1">
        <For each={props.routes}>
          {(route) => {
            const active = () =>
              props.activeRequestFile === route.file || props.activeCodePath === route.file;
            return (
              <div
                class={`group mx-1 mb-0.5 flex items-center rounded transition-colors ${
                  active() ? "bg-primary/15 text-primary" : "hover:bg-base-300"
                }`}
              >
                <button
                  type="button"
                  data-route-file={route.file}
                  class="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left"
                  onClick={() => props.onSelect(route)}
                >
                  <span
                    class={`w-12 shrink-0 rounded px-1 py-0.5 text-center font-mono text-[9.5px] font-bold ${methodTone(route.method)}`}
                  >
                    {route.method}
                  </span>
                  <span class="min-w-0 flex-1 truncate font-mono text-[11.5px] text-base-content">
                    {route.path}
                  </span>
                </button>
                <button
                  type="button"
                  data-route-code={route.file}
                  title={`Open ${route.file}`}
                  onClick={() => props.onOpenCode(route)}
                  class="btn btn-ghost btn-xs mr-1 hidden h-5 min-h-5 rounded px-1 font-mono text-[10px] text-base-content/45 group-hover:block"
                >
                  js
                </button>
              </div>
            );
          }}
        </For>
        {props.draftRequests.length > 0 && (
          <div class="mt-3 border-t border-base-content/10 pt-2">
            <div class="px-3 pb-1 text-[10px] font-semibold uppercase tracking-wide text-base-content/45">
              Drafts
            </div>
            <For each={props.draftRequests}>
              {(draft) => (
                <button
                  type="button"
                  data-draft-request={draft.id}
                  class={`mx-1 mb-0.5 flex w-[calc(100%-8px)] items-center gap-2 rounded px-2 py-1.5 text-left transition-colors ${
                    props.activeRequestId === draft.id
                      ? "bg-primary/15 text-primary"
                      : "hover:bg-base-300"
                  }`}
                  onClick={() => props.onSelectDraft(draft)}
                >
                  <span
                    class={`w-12 shrink-0 rounded px-1 py-0.5 text-center font-mono text-[9.5px] font-bold ${methodTone(draft.method)}`}
                  >
                    {draft.method}
                  </span>
                  <span class="min-w-0 flex-1 truncate font-mono text-[11.5px] text-base-content">
                    {draft.name}
                  </span>
                </button>
              )}
            </For>
          </div>
        )}
      </div>
      <div class="shrink-0 border-t border-base-content/10 p-2">
        <button
          type="button"
          data-testid="reset-routes"
          onClick={props.onReset}
          class="btn btn-ghost btn-xs h-7 min-h-7 w-full rounded-md text-[11px] text-error/85 shadow-none hover:bg-error/10 hover:text-error"
        >
          Reset starter routes
        </button>
        <p class="mt-2 text-[10.5px] leading-4 text-base-content/45">
          Handlers execute in this browser through the service-worker backend. Edits apply live.
        </p>
      </div>
    </div>
  );
}
