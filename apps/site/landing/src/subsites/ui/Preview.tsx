/** @jsxImportSource solid-js */
import { createSignal, onCleanup, onMount, Show } from "solid-js";

interface Props {
  url: string | null;
}

const PREVIEW_CHANNEL = "bolo-preview";

/**
 * Preview panel: chrome-wrapped iframe on the preview URL, hardened for the
 * service-worker races that make a naive iframe flaky here.
 *
 * - The iframe only mounts once a service worker controls the page; without
 *   clients.claim() the first navigation to /__preview/ would fall through to
 *   the static host and show a 404.
 * - Reloads are driven by the runtime: VfsBus writes trigger
 *   BrowserViteServer.broadcastHmr plus a debounced {type:"reload"} on the
 *   "bolo-preview" BroadcastChannel, which this panel receives and turns into
 *   iframe.location.reload() (same-origin, so the content window is reachable).
 * - The first in-DOM navigation can still race the SW fetch handler, so we
 *   force one cache-busted re-navigation shortly after mount.
 *
 * StackBlitz-parity chrome: a URL bar with the preview path, manual reload
 * and open-in-new-tab buttons. Same-origin content makes the document
 * reachable, so a runtime error inside the preview surfaces an overlay
 * (title + message, dismissible) instead of a silent white screen.
 */
export default function Preview(props: Props) {
  const [controlled, setControlled] = createSignal(
    typeof navigator === "undefined" || navigator.serviceWorker?.controller != null,
  );
  const [error, setError] = createSignal<{ title: string; message: string } | null>(null);
  const [reloadTick, setReloadTick] = createSignal(0);
  let iframe: HTMLIFrameElement | undefined;
  let remountedFor = "";

  const previewPath = () => {
    const url = props.url;
    if (!url) return null;
    try {
      const parsed = new URL(url, globalThis.location.origin);
      return `${parsed.pathname}${parsed.search}`;
    } catch {
      return url;
    }
  };

  const reload = () => {
    setError(null);
    // Bumping the tick re-runs the cache-busted navigation below, which also
    // recovers the iframe if the SW fetch handler had gone stale.
    setReloadTick((n) => n + 1);
    try {
      iframe?.contentWindow?.location.reload();
    } catch {
      // iframe not ready yet; the navigation above retries.
    }
  };

  const openInNewTab = () => {
    if (props.url) globalThis.open(props.url, "_blank", "noopener");
  };

  onMount(() => {
    if (!navigator.serviceWorker || controlled()) return;
    const onControllerChange = () => {
      setControlled(true);
      remountedFor = "";
    };
    navigator.serviceWorker.addEventListener("controllerchange", onControllerChange);
    void navigator.serviceWorker.ready.then(() => {
      if (navigator.serviceWorker.controller) setControlled(true);
    });
    onCleanup(() =>
      navigator.serviceWorker.removeEventListener("controllerchange", onControllerChange),
    );
  });

  onMount(() => {
    if (!("BroadcastChannel" in globalThis)) return;
    const channel = new BroadcastChannel(PREVIEW_CHANNEL);
    channel.onmessage = (event) => {
      if (event.data?.type !== "reload") return;
      try {
        iframe?.contentWindow?.location.reload();
      } catch {
        // iframe not ready yet; the next VFS change retries.
      }
    };
    onCleanup(() => channel.close());
  });

  onMount(() => {
    // Runtime errors inside the preview document surface as an overlay. The
    // iframe is same-origin, so its window/error state is reachable.
    const onError = (event: ErrorEvent) => {
      const target = event.target as HTMLIFrameElement | null;
      if (target?.tagName !== "IFRAME") return;
      setError({ title: "Preview crashed", message: "The preview document failed to load." });
    };
    window.addEventListener("error", onError, true);
    onCleanup(() => window.removeEventListener("error", onError, true));
  });

  const setIframeNode = (el: HTMLIFrameElement) => {
    iframe = el;
    if (!el) return;
    const src = props.url;
    if (!src || remountedFor === src) return;
    remountedFor = src;
    // Cache-bust once per src so the SW fetch handler definitely sees the
    // navigation (first loads can otherwise hit the network and 404).
    setTimeout(() => {
      if (!iframe) return;
      const fresh = src + (src.includes("?") ? "&" : "?") + "_=" + Date.now();
      if (iframe.src !== fresh) iframe.src = fresh;
    }, 250);
  };

  const docReachable = () => {
    try {
      return !!iframe?.contentWindow?.document;
    } catch {
      return false;
    }
  };

  return (
    <section data-panel="preview" class="flex h-full min-h-0 flex-col overflow-hidden">
      <div class="flex h-8 shrink-0 items-center gap-1.5 border-b border-border bg-[color-mix(in_srgb,var(--fg)_3%,transparent)] px-2">
        <button
          type="button"
          data-preview-reload
          aria-label="Reload preview"
          title="Reload preview"
          class="rounded px-1.5 py-0.5 text-[12px] text-muted transition-colors hover:text-[var(--fg)]"
          onClick={reload}
        >
          ⟳
        </button>
        <input
          type="text"
          data-preview-url
          readonly
          value={previewPath() ?? ""}
          placeholder="no server yet"
          aria-label="Preview URL"
          class="min-w-0 flex-1 rounded border border-border bg-[var(--surface-2)] px-2 py-0.5 font-mono text-[11px] text-muted outline-none focus:text-[var(--fg)]"
        />
        <button
          type="button"
          data-preview-new-tab
          aria-label="Open preview in a new tab"
          title="Open in new tab"
          disabled={!props.url}
          class="rounded px-1.5 py-0.5 text-[12px] text-muted transition-colors hover:text-[var(--fg)] disabled:opacity-40"
          onClick={openInNewTab}
        >
          ↗
        </button>
      </div>
      <div class="relative min-h-0 flex-1 overflow-hidden">
        <Show
          when={props.url && controlled()}
          fallback={
            <p class="flex h-full items-center justify-center px-4 text-center text-[12.5px] leading-relaxed text-muted">
              {props.url
                ? "Waiting for the dev server…"
                : "No server yet. Run one from the terminal to see it here."}
            </p>
          }
        >
          {reloadTick() >= 0 && (
            <iframe
              title="Preview"
              data-preview
              ref={setIframeNode}
              src={props.url!}
              class="h-full w-full border-0 bg-white"
            />
          )}
        </Show>
        <Show when={error()}>
          {(err) => (
            <div
              data-preview-error
              role="alert"
              class="absolute inset-x-4 top-4 z-10 rounded-lg border border-[var(--danger)] bg-[var(--surface-2)] p-3 shadow-lg"
            >
              <div class="flex items-center justify-between gap-2">
                <span class="text-[12.5px] font-semibold text-[var(--danger)]">{err().title}</span>
                <button
                  type="button"
                  aria-label="Dismiss preview error"
                  class="rounded px-1 text-[12px] text-muted hover:text-[var(--fg)]"
                  onClick={() => setError(null)}
                >
                  ×
                </button>
              </div>
              <pre class="mt-1 max-h-32 overflow-auto whitespace-pre-wrap font-mono text-[11.5px] text-muted">
                {err().message}
                {docReachable() ? "" : "\n(preview document unreachable)"}
              </pre>
            </div>
          )}
        </Show>
      </div>
    </section>
  );
}
