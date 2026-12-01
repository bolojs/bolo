/** @jsxImportSource solid-js */
import "../../../demo/client-globals";
import { createSignal, getOwner, onCleanup, onMount, runWithOwner, Show } from "solid-js";
import type { JSX } from "solid-js";
import { getLogger } from "@bolojs/log/browser";
import type { BrowserContainer, ReplResult } from "@bolojs/runtime";
import { bootSubsite, getBootedVfs } from "../../shared/boot";
import { installSwErrorTracking } from "../../shared/sw-handlers";
import {
  startPreviewServers,
  waitForPreview,
  VITE_PREVIEW_BASE,
  type PreviewServers,
} from "../../shared/preview-servers";
import { splitShellWords } from "../../shared/shell-words";
import Terminal from "../../ui/Terminal";
import Editor, { type EditorDocument } from "../../ui/Editor";
import Preview from "../../ui/Preview";
import FileTree from "../../ui/FileTree";
import WorkbenchShell from "../../workbench/WorkbenchShell";
import { createWorkbenchTabs } from "../../workbench/tabs";
import { FilesIcon, SearchIcon } from "../../workbench/icons";
import type { PanelView, SidebarView, StatusItem } from "../../workbench/types";
import QuickOpen from "../../ide/QuickOpen";
import SearchPanel from "../../ide/SearchPanel";
import { listProjectFiles } from "../../ide/project-files";
import { vibeStarterTree } from "../scaffold";
import VibeApp from "./VibeApp";
import { CodeIcon } from "../../workbench/icons";

declare global {
  var __preferLocalRolldown: boolean | undefined;
}

// See Demo.tsx: the esm.sh-hosted rolldown build panics in real browsers, so
// opt into the same-origin bundled dependency.
globalThis.__preferLocalRolldown = true;

const logger = getLogger(["bolo", "site-landing", "subsite", "vibe"]);

type BootState = "booting" | "installing" | "ready" | "error";

const statusLabels: Record<BootState, string> = {
  booting: "booting",
  installing: "installing",
  ready: "ready",
  error: "error",
};

const statusDotStyles: Record<BootState, string> = {
  booting: "bg-[var(--accent)] animate-pulse",
  installing: "bg-[var(--accent)] animate-pulse",
  ready: "bg-[var(--success)]",
  error: "bg-[var(--danger)]",
};

const VIBE_VARS = [
  "--surface:#1e1e1e",
  "--surface-2:#252526",
  "--fg:#cccccc",
  "--muted:#8b8b8b",
  "--border:#3c3c3c",
  "--accent:#db2777",
  "--accent-dim:rgba(219,39,119,0.2)",
  "--success:#4ec9b0",
  "--danger:#f14c4c",
  "color-scheme:dark",
].join(";");

const fileName = (path: string) => path.split("/").filter(Boolean).pop() ?? path;
const codeTabId = (path: string) => `code:${path}`;

/**
 * Bolt-style agentic IDE: a persistent assistant pane on the left and a real
 * project workbench on the right. The assistant is not a separate toy panel —
 * it mutates the same VFS the explorer, editor, terminal and preview expose.
 */
export default function VibeWorkbench() {
  const [bootState, setBootState] = createSignal<BootState>("booting");
  const [bootError, setBootError] = createSignal<string | null>(null);
  const [workspaceVisible, setWorkspaceVisible] = createSignal(false);
  const [previewUrl, setPreviewUrl] = createSignal<string | null>(null);
  const [documents, setDocuments] = createSignal<EditorDocument[]>([]);
  const [lines, setLines] = createSignal<string[]>([]);
  const [inputValue, setInputValue] = createSignal("");
  const [replActive, setReplActive] = createSignal(false);
  const [dirtyPaths, setDirtyPaths] = createSignal<string[]>([]);
  const [projectFiles, setProjectFiles] = createSignal<string[]>([]);
  const [quickOpenVisible, setQuickOpenVisible] = createSignal(false);
  const [runningCommand, setRunningCommand] = createSignal<string | null>(null);
  const tabs = createWorkbenchTabs();
  let container: BrowserContainer | undefined;
  let currentProcess: ReturnType<BrowserContainer["spawn"]> | null = null;
  let previewServers: PreviewServers | null = null;
  let previewPromise: Promise<void> | null = null;
  let outputMidline = false;
  let stopProjectWatch: (() => void) | null = null;
  let refreshTimer: ReturnType<typeof setTimeout> | null = null;

  const appendLine = (s: string) => setLines((prev) => [...prev, s]);
  const rootPath = () => container?.workdir ?? "/home/web";

  const refreshProjectFiles = async () => {
    if (!container) return;
    setProjectFiles(await listProjectFiles(getBootedVfs(), rootPath()));
  };

  const runToCompletion = async (proc: ReturnType<BrowserContainer["spawn"]>) => {
    const reader = proc.output.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        appendLine(value);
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
    appendLine(`${prefix}${color}exit ${exitCode}\x1b[0m\r\n`);
    outputMidline = false;
  };

  const ensurePreview = async (): Promise<void> => {
    if (previewUrl()) return;
    previewPromise ??= (async () => {
      previewServers ??= await startPreviewServers(getBootedVfs(), rootPath());
      setPreviewUrl(await waitForPreview(previewServers, VITE_PREVIEW_BASE));
    })().finally(() => {
      previewPromise = null;
    });
    return previewPromise;
  };

  const runCommand = async (command: string, args: string[], echo = false) => {
    if (!container) return 1;
    const display = [command, ...args].join(" ");
    if (echo) appendLine(`\x1b[2m~/project $ ${display}\x1b[0m\r\n`);
    setRunningCommand(display);
    try {
      let proc: ReturnType<BrowserContainer["spawn"]>;
      try {
        proc = container.spawn(command, args);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        appendLine(`\x1b[31m${command}: failed to start — ${message}\x1b[0m\r\n`);
        if (/not supported|unsupported|unimplemented|missing export/i.test(message)) {
          appendLine(
            "\x1b[2mCompatibility note: this Node.js API or package shape is not supported by bolo yet. See /docs/compat/.\x1b[0m\r\n",
          );
        }
        return 1;
      }
      currentProcess = proc;
      outputMidline = false;
      if (command === "npm" && args[0] === "run" && args[1] === "dev") {
        void ensurePreview().catch((err: unknown) => {
          const message = err instanceof Error ? err.message : String(err);
          appendLine(`\x1b[31mPreview failed to start — ${message}\x1b[0m\r\n`);
        });
      }
      const exitCode = await runToCompletion(proc);
      appendExit(exitCode);
      return exitCode;
    } finally {
      currentProcess = null;
      setRunningCommand(null);
    }
  };

  const activeCodePath = () => {
    const id = tabs.activeId();
    return id?.startsWith("code:") ? id.slice("code:".length) : null;
  };

  const owner = getOwner();
  let editorEl: JSX.Element | undefined;
  const editor = () =>
    (editorEl ??= runWithOwner(owner, () => (
      <Editor
        documents={documents()}
        activePath={activeCodePath()}
        showTabs={false}
        dirtyPaths={dirtyPaths()}
        onSelect={() => {}}
        onClose={(path) => tabs.close(codeTabId(path))}
        onChange={handleChange}
        onSave={handleSave}
      />
    )));

  const openFile = async (path: string) => {
    if (!container) return;
    const contents = await container.fs.readFile(path).catch(() => "");
    setDocuments((docs) =>
      docs.some((d) => d.path === path)
        ? docs.map((d) => (d.path === path ? { ...d, contents } : d))
        : [...docs, { path, contents }],
    );
    const id = codeTabId(path);
    tabs.open({
      id,
      kind: "code",
      title: fileName(path),
      dirty: () => dirtyPaths().includes(path),
      onClose: () => setDocuments((docs) => docs.filter((d) => d.path !== path)),
      render: () => <div class="h-full min-h-0">{tabs.activeId() === id ? editor() : null}</div>,
    });
  };

  const handleChange = (path: string, contents: string) => {
    setDocuments((docs) => docs.map((d) => (d.path === path ? { ...d, contents } : d)));
    setDirtyPaths((prev) => (prev.includes(path) ? prev : [...prev, path]));
    void container?.fs.writeFile(path, contents).then(
      () => setDirtyPaths((prev) => prev.filter((p) => p !== path)),
      (err: unknown) => {
        logger.error("vibe editor write failed", {
          error: err instanceof Error ? err.message : String(err),
        });
      },
    );
  };

  const handleSave = (path: string, contents: string) => {
    if (!container) return;
    setDirtyPaths((prev) => prev.filter((p) => p !== path));
    void container.fs.writeFile(path, contents).catch((err: unknown) => {
      logger.error("vibe editor save failed", {
        error: err instanceof Error ? err.message : String(err),
      });
      setDirtyPaths((prev) => (prev.includes(path) ? prev : [...prev, path]));
    });
  };

  const enterRepl = async () => {
    if (!container) return;
    await container.startRepl();
    appendLine('\x1b[2mWelcome to Node.js REPL. Type ".exit" to leave.\x1b[0m\r\n');
    setReplActive(true);
  };

  const handleReplLine = async (line: string): Promise<{ continuation?: boolean } | void> => {
    if (!container) return;
    if (line.trim() === ".exit") {
      container.exitRepl();
      setReplActive(false);
      appendLine("\r\n");
      return;
    }
    const result: ReplResult = await container.evalRepl(line);
    if (result.error) {
      appendLine(`\x1b[31m${result.error}\x1b[0m\r\n`);
    } else if (result.value !== undefined) {
      appendLine(`${result.value}\r\n`);
    }
    return result.continuation ? { continuation: true } : {};
  };

  const handleSubmit = async (line: string): Promise<{ continuation?: boolean } | void> => {
    setInputValue("");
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
    await runCommand(command, args);
  };

  const reportBootFailure = (err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    setBootError(message);
    appendLine(`\x1b[31m${message}\x1b[0m\r\n`);
    logger.error("vibe boot failed", { error: message });
    setBootState("error");
  };

  const keydown = (event: KeyboardEvent) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "p") {
      event.preventDefault();
      setQuickOpenVisible(true);
    }
  };

  onMount(() => {
    installSwErrorTracking();
    window.addEventListener("keydown", keydown);
    onCleanup(() => {
      window.removeEventListener("keydown", keydown);
      stopProjectWatch?.();
      if (refreshTimer) clearTimeout(refreshTimer);
    });
    void (async () => {
      try {
        container = await bootSubsite("vibe");
        await container.mount(vibeStarterTree);
        stopProjectWatch ??= getBootedVfs().watch("**", () => {
          if (refreshTimer) clearTimeout(refreshTimer);
          refreshTimer = setTimeout(() => void refreshProjectFiles(), 250);
        }).close;
        setBootState("installing");
        const installExit = await runCommand("npm", ["install", "--ignore-scripts"], true);
        if (installExit !== 0) throw new Error(`npm install exited with code ${installExit}`);
        await refreshProjectFiles();
        await openFile(`${container.workdir}/src/App.jsx`).catch(() => {});
        appendLine(
          "\x1b[2mReady. Ask the assistant for a change, edit files directly, or run `npm run dev`.\x1b[0m\r\n",
        );
        setBootState("ready");
      } catch (err) {
        reportBootFailure(err);
      }
    })();
  });

  const openAssistantResult = () => {
    void refreshProjectFiles();
    const entry = `${rootPath()}/src/App.jsx`;
    void openFile(entry);
  };

  const chatPane = () => (
    <VibeApp
      getContainer={() => container}
      onOutput={appendLine}
      onDevServer={() => {
        void ensurePreview().catch((err: unknown) => {
          logger.error("vibe preview start failed", {
            error: err instanceof Error ? err.message : String(err),
          });
        });
      }}
      onTurnComplete={openAssistantResult}
      ready={bootState() === "ready"}
    />
  );

  const explorerView: SidebarView = {
    id: "explorer",
    title: "Explorer",
    icon: <FilesIcon class="size-5" />,
    width: 250,
    render: () => (
      <FileTree
        vfs={getBootedVfs()}
        root={rootPath()}
        activePath={activeCodePath()}
        dirtyPaths={dirtyPaths()}
        onSelect={(path) => void openFile(path)}
        onCreate={() => void refreshProjectFiles()}
        onRename={(oldPath, newPath) => {
          setDocuments((docs) =>
            docs.map((d) => (d.path === oldPath ? { ...d, path: newPath } : d)),
          );
          const id = codeTabId(oldPath);
          const tab = tabs.tabs().find((t) => t.id === id);
          if (tab) {
            tabs.close(id);
            tabs.open({ ...tab, id: codeTabId(newPath), title: fileName(newPath) });
          }
          void refreshProjectFiles();
        }}
        onDelete={(path) => {
          setDocuments((docs) => docs.filter((d) => d.path !== path));
          tabs.close(codeTabId(path));
          void refreshProjectFiles();
        }}
        exclude={(path) =>
          path.includes("node_modules") ||
          path.includes("/.npm-cache/") ||
          path.endsWith("/.npm-cache")
        }
      />
    ),
  };

  const searchView: SidebarView = {
    id: "search",
    title: "Search",
    icon: <SearchIcon class="size-5" />,
    width: 290,
    render: () => (
      <SearchPanel
        vfs={getBootedVfs()}
        root={rootPath()}
        files={projectFiles()}
        onOpenFile={(path) => void openFile(path)}
      />
    ),
  };

  const bottomPanels: PanelView[] = [
    {
      id: "terminal",
      title: "Terminal",
      render: () => (
        <Terminal
          lines={lines()}
          disabled={bootState() !== "ready"}
          inputValue={inputValue()}
          prompt={replActive() ? "\x1b[36m>\x1b[0m " : "\x1b[36m~/project\x1b[0m $ "}
          onSubmit={handleSubmit}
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
        </span>
      ),
    },
    {
      id: "running-command",
      side: "left",
      render: () => (
        <span data-running-command class="max-w-64 truncate font-mono text-[10.5px]">
          {runningCommand()}
        </span>
      ),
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

  const quickOpenButton = () => (
    <>
      <button
        type="button"
        data-quick-open-button
        class="flex h-7 w-full items-center justify-center gap-2 rounded border border-border bg-[var(--surface-2)] px-3 text-[12px] text-muted transition-colors hover:text-[var(--fg)]"
        onClick={() => setQuickOpenVisible(true)}
      >
        <span class="truncate">{activeCodePath() ?? "Search files"}</span>
        <kbd class="rounded border border-border px-1 font-sans text-[10px] text-muted">Ctrl P</kbd>
      </button>
      <QuickOpen
        open={quickOpenVisible()}
        files={projectFiles()}
        root={rootPath()}
        onClose={() => setQuickOpenVisible(false)}
        onOpenFile={(path) => void openFile(path)}
      />
    </>
  );

  const bootPlaceholder = () => (
    <div data-panel="vibe-boot" class="grid h-full place-items-center p-8">
      <div class="max-w-sm text-center">
        <h2 class="text-[15px] font-semibold text-[var(--fg)]">
          {bootState() === "error" ? "The workspace could not start" : "Preparing the workspace"}
        </h2>
        <p class="mt-2 text-[12.5px] leading-5 text-muted">
          {bootState() === "error"
            ? (bootError() ?? "An unknown runtime error occurred.")
            : "Installing the starter project inside the browser runtime."}
        </p>
      </div>
    </div>
  );

  return (
    <div
      data-vibe-root
      data-subsite="vibe"
      data-boot-state={bootState()}
      data-chrome="ide"
      style={VIBE_VARS}
      class="flex h-full min-h-0 overflow-hidden rounded-xl border border-border bg-[var(--surface-2)] text-[var(--fg)]"
    >
      <aside class="flex w-[350px] shrink-0 flex-col overflow-hidden border-r border-border bg-[var(--surface)] xl:w-[380px]">
        {chatPane()}
      </aside>
      <div class="relative min-w-0 flex-1 overflow-hidden">
        <Show
          when={workspaceVisible()}
          fallback={
            <div data-preview-first class="h-full min-h-0 bg-[var(--surface-2)]">
              <Preview url={previewUrl()} />
            </div>
          }
        >
          <WorkbenchShell
            subsite="vibe"
            chrome="ide"
            framed={false}
            sidebarInitiallyVisible={false}
            panels={["chat", "file-tree", "editor", "preview", "terminal"]}
            bootState={bootState()}
            titlebar={{
              title: "Vibe project",
              subtitle: "agent + live workspace",
              renderCenter: quickOpenButton,
            }}
            sidebar={[explorerView, searchView]}
            tabs={tabs}
            right={{
              id: "preview",
              title: "Preview",
              render: () => <Preview url={previewUrl()} />,
            }}
            bottom={bottomPanels}
            status={statusItems}
            placeholder={bootState() === "ready" ? null : bootPlaceholder()}
          />
        </Show>
        <button
          type="button"
          data-workspace-toggle
          aria-pressed={workspaceVisible()}
          title={workspaceVisible() ? "Back to preview" : "Show code workspace"}
          class="absolute right-3 top-3 z-20 flex h-8 items-center gap-1.5 rounded-md border border-border bg-[var(--surface)] px-2.5 text-[11.5px] font-medium text-muted shadow-sm transition-colors hover:text-[var(--fg)]"
          onClick={() => setWorkspaceVisible((visible) => !visible)}
        >
          <CodeIcon class="size-3.5" />
          {workspaceVisible() ? "Preview" : "Code"}
        </button>
      </div>
    </div>
  );
}
