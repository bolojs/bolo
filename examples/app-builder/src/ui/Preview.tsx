import { useCallback, useEffect, useRef, useState } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

interface Props {
  url: string | null;
}

const PREVIEW_CHANNEL = "bolo-preview";

/**
 * Preview pane with StackBlitz-parity chrome: URL bar, manual reload and
 * open-in-new-tab. The iframe is same-origin (service-worker served), so a
 * failed document surfaces as an error overlay instead of a silent blank.
 */
export default function Preview({ url }: Props) {
  const [controlled, setControlled] = useState(() => navigator.serviceWorker?.controller != null);
  const [iframeKey, setIframeKey] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);

  // ponytail: without clients.claim() in the SW, the first page isn't SW-
  // controlled. The iframe might mount and navigate to /__preview/ BEFORE the
  // controller is set, falling through to vite (which returns app-builder's
  // HTML — React crashes inside the iframe and it ends up blank). Bumping the
  // key on controllerchange forces a remount AFTER SW takes control so the
  // iframe re-navigates and SW.onFetch routes it to BrowserViteServer.
  useEffect(() => {
    if (controlled || !navigator.serviceWorker) return;
    const onControllerChange = () => {
      setControlled(true);
      setIframeKey((k) => k + 1);
    };
    navigator.serviceWorker.addEventListener("controllerchange", onControllerChange);
    navigator.serviceWorker.ready.then(() => {
      if (navigator.serviceWorker.controller) {
        setControlled(true);
        setIframeKey((k) => k + 1);
      }
    });
    return () => navigator.serviceWorker.removeEventListener("controllerchange", onControllerChange);
  }, [controlled]);

  // ponytail: BrowserViteServer is wired at boot with VFS auto-reload over a
  // BroadcastChannel. The iframe reloads itself when files change instead of
  // needing a @vite/client HMR runtime — fine for the app-builder use case
  // where every agent write should refresh what's shown.
  useEffect(() => {
    if (!("BroadcastChannel" in globalThis)) return;
    const bc = new BroadcastChannel(PREVIEW_CHANNEL);
    bc.onmessage = (e) => {
      if (e.data?.type !== "reload") return;
      const win = iframeRef.current?.contentWindow;
      if (win) {
        try {
          win.location.reload();
        } catch {
          // iframe may not be ready yet or cross-origin; next VFS change will retry
        }
      }
    };
    return () => bc.close();
  }, []);

  // Runtime errors inside the preview document surface as an overlay.
  useEffect(() => {
    const onError = (event: ErrorEvent) => {
      const target = event.target as HTMLIFrameElement | null;
      if (target?.tagName !== "IFRAME") return;
      setError("The preview document failed to load.");
    };
    window.addEventListener("error", onError, true);
    return () => window.removeEventListener("error", onError, true);
  }, []);

  // ponytail: belt-and-suspenders for the iframe-first-navigation race. Even
  // with the key remount on controllerchange, persistent/fresh sessions with
  // a SW already controlling render the iframe at mount time with src set —
  // but the iframe's first navigation can still 404 (Chrome shows the error
  // page) because the SW fetch handler isn't live yet. Force a cache-busted
  // re-navigation once the iframe is in the DOM so SW definitely sees it.
  // Memoized on `src` so re-renders don't queue a fresh setTimeout each
  // commit — without this every render called old(null)+new(el) on the ref,
  // each `el` scheduling its own cache-buster that aborted the prior
  // in-flight load (Firefox: NS_BINDING_ABORTED -> CORRUPTED_CONTENT cascade).
  //
  // A null `url` means the container has not announced its preview yet
  // (npm install still running): the placeholder below renders instead of
  // navigating the iframe to a project that does not exist yet.
  const src = url ? url : "";
  const setIframeNode = useCallback((el: HTMLIFrameElement | null) => {
    iframeRef.current = el;
    if (!el || !src) return;
    setTimeout(() => {
      if (!iframeRef.current) return;
      const fresh = src + (src.includes("?") ? "&" : "?") + "_=" + Date.now();
      if (iframeRef.current.src !== fresh) iframeRef.current.src = fresh;
    }, 250);
  }, [src]);

  const reload = () => {
    setError(null);
    setIframeKey((k) => k + 1);
    try {
      iframeRef.current?.contentWindow?.location.reload();
    } catch {
      // iframe not ready yet; the remount above retries.
    }
  };

  const openInNewTab = () => {
    window.open(src, "_blank", "noopener");
  };

  const path = (() => {
    if (!src) return "";
    try {
      return new URL(src, location.origin).pathname;
    } catch {
      return src;
    }
  })();

  if (!controlled) {
    return (
      <div className="flex h-full flex-col gap-2 p-3">
        <p className="text-sm text-muted-foreground">Waiting for dev server…</p>
        <Skeleton className="h-full w-full" />
      </div>
    );
  }

  if (!src) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex h-8 shrink-0 items-center gap-1.5 border-b border-border px-2">
          <input
            type="text"
            data-preview-url
            readOnly
            value=""
            placeholder="no server yet"
            aria-label="Preview URL"
            className="min-w-0 flex-1 rounded border border-border bg-[var(--surface-container)] px-2 py-0.5 font-mono text-[11px] text-muted-foreground outline-none"
          />
        </div>
        <div className="flex min-h-0 flex-1 items-center justify-center p-3">
          <p className="text-sm text-muted-foreground">
            No server yet — installing dependencies. The preview appears when the app is ready.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-8 shrink-0 items-center gap-1.5 border-b border-border px-2">
        <button
          type="button"
          data-preview-reload
          aria-label="Reload preview"
          title="Reload preview"
          className="rounded px-1.5 py-0.5 text-[12px] text-muted-foreground transition-colors hover:text-foreground"
          onClick={reload}
        >
          ⟳
        </button>
        <input
          type="text"
          data-preview-url
          readOnly
          value={path}
          aria-label="Preview URL"
          className="min-w-0 flex-1 rounded border border-border bg-[var(--surface-container)] px-2 py-0.5 font-mono text-[11px] text-muted-foreground outline-none"
        />
        <button
          type="button"
          data-preview-new-tab
          aria-label="Open preview in a new tab"
          title="Open in new tab"
          className="rounded px-1.5 py-0.5 text-[12px] text-muted-foreground transition-colors hover:text-foreground"
          onClick={openInNewTab}
        >
          ↗
        </button>
      </div>
      <div className="relative min-h-0 flex-1">
        <iframe
          key={iframeKey}
          ref={setIframeNode}
          src={src}
          title="preview"
          className="h-full w-full border-none bg-white"
        />
        {error && (
          <div
            data-preview-error
            role="alert"
            className="absolute inset-x-4 top-4 z-10 rounded-lg border border-destructive bg-[var(--surface-container)] p-3 shadow-lg"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12.5px] font-semibold text-destructive">Preview crashed</span>
              <button
                type="button"
                aria-label="Dismiss preview error"
                className="rounded px-1 text-[12px] text-muted-foreground hover:text-foreground"
                onClick={() => setError(null)}
              >
                ×
              </button>
            </div>
            <pre className={cn("mt-1 whitespace-pre-wrap font-mono text-[11.5px] text-muted-foreground")}>
              {error}
            </pre>
          </div>
        )}
      </div>
    </div>
  );
}
