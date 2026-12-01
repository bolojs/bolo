/** @jsxImportSource solid-js */
import "../../demo/client-globals";
import { createEffect, createSignal, getOwner, onCleanup, onMount, runWithOwner } from "solid-js";
import type { JSX } from "solid-js";
import { createStore } from "solid-js/store";
import * as v from "valibot";
import { getLogger } from "@bolojs/log/browser";
import type { BrowserContainer, ReplResult } from "@bolojs/runtime";
import type { SWSandbox } from "@bolojs/sandbox";
import { bootSubsite, getBootedVfs } from "../shared/boot";
import { installSwErrorTracking } from "../shared/sw-handlers";
import { splitShellWords } from "../shared/shell-words";
import Editor, { type EditorDocument } from "../ui/Editor";
import Terminal from "../ui/Terminal";
import WorkbenchShell from "../workbench/WorkbenchShell";
import { createWorkbenchTabs } from "../workbench/tabs";
import type { PanelView, SidebarView, StatusItem } from "../workbench/types";
import { CollectionIcon } from "../workbench/icons";
import { AppBackend, VIRTUAL_BASE, type BackendFs, type RouteSummary } from "./backend";
import { apiFetch } from "./client";
import { schemaForPath } from "./contract";
import {
  clearRouteSnapshot,
  loadRouteSnapshot,
  routeSnapshot,
  saveRouteSnapshot,
} from "./persistence";
import { STARTER_PACKAGE_JSON, STARTER_ROUTES } from "./starter";
import RoutesSidebar from "./RoutesSidebar";
import RequestEditor from "./RequestEditor";
import ResponsePanel from "./ResponsePanel";
import {
  enabledRows,
  emptyResponse,
  paramsFromPath,
  pathWithParams,
  row,
  type KeyValueRow,
  type RequestDraft,
  type ResponseView,
} from "./request-model";

const logger = getLogger(["bolo", "site-landing", "subsite", "app"]);

type BootState = "booting" | "ready" | "error";
type ApplyState = "idle" | "saving" | "applied";

const statusLabels: Record<BootState, string> = {
  booting: "booting",
  ready: "ready",
  error: "error",
};

const statusDotStyles: Record<BootState, string> = {
  booting: "bg-[var(--accent)] animate-pulse",
  ready: "bg-[var(--success)]",
  error: "bg-[var(--danger)]",
};

const codeTabId = (path: string) => `code:${path}`;
const requestTabId = (id: string) => `request:${id}`;
const fileName = (path: string) => path.split("/").filter(Boolean).pop() ?? path;
const requestName = (file: string) => fileName(file).replace(/\.js$/, "");

const DRAFT_STORAGE_KEY = "bolo-app:request-drafts";

const API_WORKBENCH_VARS = [
  "--surface:var(--color-base-200)",
  "--surface-2:var(--color-base-100)",
  "--fg:var(--color-base-content)",
  "--muted:var(--color-neutral-content)",
  "--border:color-mix(in srgb, var(--color-base-content) 11%, transparent)",
  "--accent:var(--color-primary)",
  "--accent-dim:color-mix(in srgb, var(--color-primary) 18%, transparent)",
  "--success:var(--color-success)",
  "--danger:var(--color-error)",
  "color-scheme:dark",
].join(";");

const loadStoredDrafts = (): Record<string, RequestDraft> => {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(DRAFT_STORAGE_KEY) ?? "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed as Record<string, RequestDraft>).filter(
        ([, draft]) =>
          draft &&
          typeof draft.id === "string" &&
          typeof draft.method === "string" &&
          typeof draft.path === "string" &&
          Array.isArray(draft.params) &&
          Array.isArray(draft.headers),
      ),
    );
  } catch {
    return {};
  }
};

/**
 * A real API client over bolo's in-browser backend: collections/routes on
 * the left, request tabs and editable route handlers in the center, response
 * inspection on the right, and the runtime terminal below. The client panes
 * are first-class product UI, but they exercise the same live service-worker
 * backend rather than a mocked request/response loop.
 */
export default function AppWorkbench() {
  const [bootState, setBootState] = createSignal<BootState>("booting");
  const [applyState, setApplyState] = createSignal<ApplyState>("idle");
  const [routes, setRoutes] = createSignal<RouteSummary[]>([]);
  const [documents, setDocuments] = createSignal<EditorDocument[]>([]);
  const [termLines, setTermLines] = createSignal<string[]>([]);
  const [replActive, setReplActive] = createSignal(false);
  const [sendingId, setSendingId] = createSignal<string | null>(null);
  const [lastRequestId, setLastRequestId] = createSignal<string | null>(null);
  const [drafts, setDrafts] = createStore<Record<string, RequestDraft>>(loadStoredDrafts());
  const [responses, setResponses] = createStore<Record<string, ResponseView>>({});
  const tabs = createWorkbenchTabs();

  let container: BrowserContainer | undefined;
  let routesDirPath: string | undefined;
  let backend: AppBackend | undefined;
  let applyTimer: ReturnType<typeof setTimeout> | undefined;
  let appliedTimer: ReturnType<typeof setTimeout> | undefined;
  let outputMidline = false;
  let currentProcess: ReturnType<BrowserContainer["spawn"]> | null = null;

  const activeCodePath = () => {
    const id = tabs.activeId();
    return id?.startsWith("code:") ? id.slice("code:".length) : null;
  };

  const activeRequestId = () => {
    const id = tabs.activeId();
    return id?.startsWith("request:") ? id.slice("request:".length) : lastRequestId();
  };

  createEffect(() => {
    const id = tabs.activeId();
    if (id?.startsWith("request:")) setLastRequestId(id.slice("request:".length));
  });

  createEffect(() => {
    localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(drafts));
  });

  const newDraft = (partial: Partial<RequestDraft> & { id: string }): RequestDraft => ({
    name: partial.name ?? "New request",
    method: partial.method ?? "GET",
    path: partial.path ?? "/api/v1/hello",
    params: partial.params ?? paramsFromPath(partial.path ?? "/api/v1/hello"),
    headers: partial.headers ?? [row()],
    bodyType: partial.bodyType ?? "none",
    body: partial.body ?? "",
    ...(partial.file ? { file: partial.file } : {}),
    id: partial.id,
  });

  const patchDraft = (id: string, patch: Partial<RequestDraft>) => {
    setDrafts(id, (draft) => ({ ...draft, ...patch }));
    if (patch.path !== undefined) {
      setDrafts(id, "params", paramsFromPath(patch.path));
    }
  };

  const syncPathFromParams = (id: string, params: KeyValueRow[]) => {
    const base = (drafts[id]?.path ?? "").split("?", 2)[0] ?? "";
    const query = new URLSearchParams();
    for (const item of params) {
      if (item.enabled && item.key.trim()) query.set(item.key.trim(), item.value);
    }
    const text = query.toString();
    setDrafts(id, "path", text ? `${base}?${text}` : base);
  };

  const updateRow = (
    id: string,
    section: "params" | "headers",
    index: number,
    field: "key" | "value" | "enabled",
    value: string | boolean,
  ) => {
    setDrafts(id, section, (items) => {
      const next: KeyValueRow[] = [...items];
      next[index] = { ...(next[index] ?? row()), [field]: value };
      const last = next[next.length - 1];
      if (last && (last.key || last.value)) next.push(row());
      if (section === "params") syncPathFromParams(id, next);
      return next;
    });
  };

  const removeRow = (id: string, section: "params" | "headers", index: number) => {
    setDrafts(id, section, (items) => {
      const next = items.filter((_, itemIndex) => itemIndex !== index);
      const last = next[next.length - 1];
      if (!last || last.key || last.value) next.push(row());
      if (section === "params") syncPathFromParams(id, next);
      return next;
    });
  };

  const openRequest = (draft: RequestDraft) => {
    if (!drafts[draft.id]) setDrafts(draft.id, draft);
    setLastRequestId(draft.id);
    tabs.open({
      id: requestTabId(draft.id),
      kind: "request",
      title: draft.name,
      render: () => (
        <RequestEditor
          draft={drafts[draft.id] ?? draft}
          sending={sendingId() === draft.id}
          disabled={bootState() !== "ready"}
          onPatch={(patch) => patchDraft(draft.id, patch)}
          onRowChange={(section, index, field, value) =>
            updateRow(draft.id, section, index, field, value)
          }
          onRowRemove={(section, index) => removeRow(draft.id, section, index)}
          onSend={() => void sendRequest(draft.id)}
          {...(draft.file ? { onEditHandler: () => void openRouteFile(draft.file!) } : {})}
        />
      ),
    });
  };

  const draftForRoute = (route: RouteSummary): RequestDraft =>
    drafts[route.file] ??
    newDraft({
      id: route.file,
      file: route.file,
      name: requestName(route.file),
      method: route.method,
      path: route.path,
    });

  const selectRoute = (route: RouteSummary) => {
    openRequest(draftForRoute(route));
  };

  const createDraftRequest = () => {
    const id = `draft-${Date.now().toString(36)}`;
    openRequest(newDraft({ id, name: "New request" }));
  };

  const openRouteFile = async (file: string) => {
    if (!container) return;
    const contents = await container.fs.readFile(file).catch(() => "");
    setDocuments((docs) =>
      docs.some((d) => d.path === file) ? docs : [...docs, { path: file, contents }],
    );
    const id = codeTabId(file);
    tabs.open({
      id,
      kind: "code",
      title: fileName(file),
      onClose: () => setDocuments((docs) => docs.filter((d) => d.path !== file)),
      render: () => <div class="h-full min-h-0">{tabs.activeId() === id ? editor() : null}</div>,
    });
  };

  const applyRoutes = async () => {
    if (!backend) return;
    try {
      setApplyState("saving");
      const list = await backend.reload();
      setRoutes(list);
      for (const error of backend.errors) {
        appendTerm(`\x1b[31m${error.file.replace(/^.*\//, "")}: ${error.message}\x1b[0m\r\n`);
      }
      if (container && routesDirPath) {
        await saveRouteSnapshot(routeSnapshot(getBootedVfs(), routesDirPath));
      }
      setApplyState("applied");
      clearTimeout(appliedTimer);
      appliedTimer = setTimeout(() => setApplyState("idle"), 1500);
    } catch (err) {
      logger.error("route reload failed", {
        error: err instanceof Error ? err.message : String(err),
      });
      setApplyState("idle");
    }
  };

  const handleEditorChange = (path: string, contents: string) => {
    setDocuments((docs) => docs.map((d) => (d.path === path ? { ...d, contents } : d)));
    clearTimeout(applyTimer);
    applyTimer = setTimeout(() => {
      void container?.fs.writeFile(path, contents).then(applyRoutes);
    }, 400);
  };

  const resetRoutes = async () => {
    await clearRouteSnapshot();
    globalThis.location.reload();
  };

  const sendRequest = async (id: string) => {
    const draft = drafts[id];
    if (!draft || sendingId()) return;
    setSendingId(id);
    const started = performance.now();
    try {
      const headers = enabledRows(draft.headers);
      if (
        draft.bodyType === "json" &&
        draft.body &&
        !Object.keys(headers).some((k) => k.toLowerCase() === "content-type")
      ) {
        headers["content-type"] = "application/json";
      }
      const res = await apiFetch({
        method: draft.method,
        path: pathWithParams(draft.path, draft.params),
        headers,
        ...(draft.bodyType === "none" ? {} : { body: draft.body }),
      });
      const raw = await res.text();
      let pretty = raw;
      let contract: ResponseView["contract"] = { checked: false, ok: false };
      try {
        const parsed: unknown = JSON.parse(raw);
        pretty = JSON.stringify(parsed, null, 2);
        const schema = schemaForPath(
          new URL(res.url, location.origin).pathname.replace(new RegExp(`^${VIRTUAL_BASE}`), ""),
        );
        if (schema) {
          const result = v.safeParse(schema, parsed);
          contract = result.success
            ? { checked: true, ok: true }
            : { checked: true, ok: false, issue: v.summarize(result.issues) };
        }
      } catch {
        // Non-JSON response: show raw text and skip contract validation.
      }
      setResponses(id, {
        status: res.status,
        statusText: res.statusText,
        headers: [...res.headers.entries()],
        body: pretty,
        durationMs: performance.now() - started,
        sizeBytes: new Blob([raw]).size,
        contract,
      });
    } catch (err) {
      setResponses(id, {
        ...emptyResponse,
        statusText: "request failed",
        body: err instanceof Error ? err.message : String(err),
        durationMs: performance.now() - started,
      });
    } finally {
      setSendingId(null);
    }
  };

  const appendTerm = (s: string) => setTermLines((prev) => [...prev, s]);

  const runToCompletion = async (proc: ReturnType<BrowserContainer["spawn"]>) => {
    const reader = proc.output.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        appendTerm(value);
        outputMidline = !/[\r\n]$/.test(value);
      }
    } finally {
      reader.releaseLock();
    }
    return proc.exit;
  };

  const appendExit = (exitCode: number) => {
    const prefix = outputMidline ? "\r\n" : "";
    const color = exitCode === 0 ? "\x1b[2m" : "\x1b[31m";
    appendTerm(`${prefix}${color}exit ${exitCode}\x1b[0m\r\n`);
    outputMidline = false;
  };

  const runTermCommand = async (command: string, args: string[]) => {
    if (!container) return;
    appendTerm(`\x1b[2m~/project $ ${[command, ...args].join(" ")}\x1b[0m\r\n`);
    try {
      const proc = container.spawn(command, args);
      currentProcess = proc;
      outputMidline = false;
      appendExit(await runToCompletion(proc));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      appendTerm(`\x1b[31m${command}: failed to start — ${message}\x1b[0m\r\n`);
      if (/not supported|unsupported|unimplemented|missing export/i.test(message)) {
        appendTerm(
          "\x1b[2mCompatibility note: this Node.js API or package shape is not supported by bolo yet. See /docs/compat/.\x1b[0m\r\n",
        );
      }
    } finally {
      currentProcess = null;
    }
  };

  const enterRepl = async () => {
    if (!container) return;
    await container.startRepl();
    appendTerm('\x1b[2mWelcome to Node.js REPL. Type ".exit" to leave.\x1b[0m\r\n');
    setReplActive(true);
  };

  const handleReplLine = async (line: string): Promise<{ continuation?: boolean } | void> => {
    if (!container) return;
    if (line.trim() === ".exit") {
      container.exitRepl();
      setReplActive(false);
      appendTerm("\r\n");
      return;
    }
    const result: ReplResult = await container.evalRepl(line);
    if (result.error) {
      appendTerm(`\x1b[31m${result.error}\x1b[0m\r\n`);
    } else if (result.value !== undefined) {
      appendTerm(`${result.value}\r\n`);
    }
    return result.continuation ? { continuation: true } : {};
  };

  const handleTermSubmit = async (line: string): Promise<{ continuation?: boolean } | void> => {
    if (!container) return;
    if (replActive()) return handleReplLine(line);
    const trimmed = line.trim();
    if (!trimmed) return;
    const [command, ...args] = splitShellWords(trimmed);
    if (!command) return;
    if (command === "node" && args.length === 0) {
      await enterRepl();
      return;
    }
    await runTermCommand(command, args);
  };

  onMount(() => {
    installSwErrorTracking();
    const samples: RequestDraft[] = [
      newDraft({
        id: "sample:httpbin-get",
        name: "httpbin GET",
        method: "GET",
        path: "https://httpbin.org/get?source=bolo",
      }),
      newDraft({
        id: "sample:httpbin-post",
        name: "httpbin POST",
        method: "POST",
        path: "https://httpbin.org/post",
        bodyType: "json",
        body: JSON.stringify({ source: "bolo", runtime: "browser" }, null, 2),
      }),
    ];
    for (const sample of samples) {
      if (!drafts[sample.id]) setDrafts(sample.id, sample);
    }
    appendTerm(
      "\x1b[2mBackend workspace terminal — node, npm, npx and git share the routes' VFS.\x1b[0m\r\n",
    );
    onCleanup(() => {
      clearTimeout(applyTimer);
      clearTimeout(appliedTimer);
    });
    void (async () => {
      try {
        container = await bootSubsite("app");
        const fs = container.fs as unknown as BackendFs;
        const routesDir = `${container.workdir}/routes`;
        routesDirPath = routesDir;
        const saved = await loadRouteSnapshot();
        await fs.writeFile(`${container.workdir}/package.json`, STARTER_PACKAGE_JSON);
        if (saved) {
          for (const [path, contents] of Object.entries(saved)) {
            await fs.writeFile(path, contents);
          }
        }
        // Starters are additive: users with an older saved route snapshot
        // still receive newly shipped example routes without losing edits.
        for (const route of STARTER_ROUTES) {
          const path = `${container.workdir}/${route.file}`;
          if (!saved?.[path]) await fs.writeFile(path, route.contents);
        }

        backend = new AppBackend(fs, routesDir);
        const list = await backend.reload();
        setRoutes(list);

        const sandbox = (globalThis as unknown as { __sandbox?: SWSandbox }).__sandbox;
        sandbox?.onFetch((req) => {
          const pathname = new URL(req.url).pathname;
          if (!pathname.startsWith(`${VIRTUAL_BASE}/`) && pathname !== VIRTUAL_BASE) {
            throw new Error("not handled by /app backend");
          }
          if (!backend) throw new Error("backend not ready");
          return backend.handle(req);
        });

        setBootState("ready");
        const first = list.find((r) => r.file.endsWith("hello.js")) ?? list[0];
        if (first) selectRoute(first);
      } catch (err) {
        logger.error("app subsite boot failed", {
          error: err instanceof Error ? err.message : String(err),
        });
        setBootState("error");
      }
    })();
  });

  const owner = getOwner();
  let editorEl: JSX.Element | undefined;
  const editor = () =>
    (editorEl ??= runWithOwner(owner, () => (
      <Editor
        documents={documents()}
        activePath={activeCodePath()}
        showTabs={false}
        onSelect={() => {}}
        onClose={(path) => tabs.close(codeTabId(path))}
        onChange={handleEditorChange}
      />
    )));

  const sidebarViews: SidebarView[] = [
    {
      id: "routes",
      title: "Collection",
      icon: <CollectionIcon class="size-5" />,
      width: 270,
      render: () => (
        <RoutesSidebar
          routes={routes()}
          activeRequestFile={drafts[activeRequestId() ?? ""]?.file}
          activeRequestId={activeRequestId() ?? undefined}
          activeCodePath={activeCodePath()}
          draftRequests={Object.values(drafts).filter((draft) => !draft.file)}
          onSelect={selectRoute}
          onSelectDraft={openRequest}
          onOpenCode={(route) => void openRouteFile(route.file)}
          onNewRequest={createDraftRequest}
          onReset={() => void resetRoutes()}
        />
      ),
    },
  ];

  const activeResponse = () => responses[activeRequestId() ?? ""] ?? emptyResponse;

  const bottomPanels: PanelView[] = [
    {
      id: "terminal",
      title: "Terminal",
      render: () => (
        <Terminal
          lines={termLines()}
          disabled={bootState() !== "ready"}
          prompt={replActive() ? "\x1b[36m>\x1b[0m " : "\x1b[36m~/project\x1b[0m $ "}
          onSubmit={handleTermSubmit}
          onInterrupt={() => currentProcess?.kill()}
        />
      ),
    },
  ];

  const statusItems: StatusItem[] = [
    {
      id: "boot-state",
      side: "left",
      render: () => (
        <span class="flex items-center gap-2">
          <span class={`size-2 rounded-full ${statusDotStyles[bootState()]}`} />
          <span>{statusLabels[bootState()]}</span>
          {applyState() === "applied" && <span data-testid="applied">routes applied</span>}
        </span>
      ),
    },
    {
      id: "workspace",
      side: "right",
      render: () => <span class="font-mono text-[10.5px]">virtual backend :8787</span>,
    },
    {
      id: "terminal-toggle",
      side: "right",
      render: (ctx) => (
        <button
          type="button"
          aria-expanded={ctx.panelVisible()}
          class="rounded px-1.5 py-0.5 transition-colors hover:text-[var(--fg)]"
          classList={{ "text-[var(--fg)]": ctx.panelVisible() }}
          onClick={() => ctx.togglePanel()}
        >
          Terminal
        </button>
      ),
    },
  ];

  return (
    <WorkbenchShell
      subsite="app"
      chrome="ide"
      panels={["routes", "editor", "request", "response", "terminal"]}
      bootState={bootState()}
      attrs={{ "data-apply-state": applyState, "data-theme": "api-dark" }}
      styleVars={API_WORKBENCH_VARS}
      titlebar={{ title: "API workspace", subtitle: "in-browser backend" }}
      sidebar={sidebarViews}
      tabs={tabs}
      right={{
        id: "response",
        title: "Response",
        render: () => (
          <ResponsePanel response={activeResponse()} sending={sendingId() === activeRequestId()} />
        ),
      }}
      bottom={bottomPanels}
      status={statusItems}
      placeholder={
        bootState() === "ready" ? null : (
          <div data-panel="app-boot" class="grid h-full place-items-center p-8">
            <div class="max-w-sm text-center">
              <h2 class="text-[15px] font-semibold text-[var(--fg)]">
                {bootState() === "error"
                  ? "The backend workspace could not start"
                  : "Starting the API workspace"}
              </h2>
              <p class="mt-2 text-[12.5px] leading-5 text-muted">
                {bootState() === "error"
                  ? "Reload to boot a fresh browser container."
                  : "Booting the browser runtime and loading the starter routes."}
              </p>
            </div>
          </div>
        )
      }
    />
  );
}
