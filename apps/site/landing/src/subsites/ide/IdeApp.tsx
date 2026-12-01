/** @jsxImportSource solid-js */
import "../../demo/client-globals";
import { createSignal, getOwner, onCleanup, onMount, runWithOwner, Show } from "solid-js";
import type { JSX } from "solid-js";
import { getLogger } from "@bolojs/log/browser";
import type { BrowserContainer, ReplResult } from "@bolojs/runtime";
import type { FileSystemTree } from "@bolojs/runtime";
import { bootSubsite, getBootedVfs } from "../shared/boot";
import { installSwErrorTracking } from "../shared/sw-handlers";
import { startPreviewServers, waitForPreview } from "../shared/preview-servers";
import { splitShellWords } from "../shared/shell-words";
import Terminal from "../ui/Terminal";
import Editor, { type EditorDocument } from "../ui/Editor";
import Preview from "../ui/Preview";
import FileTree from "../ui/FileTree";
import WorkbenchShell from "../workbench/WorkbenchShell";
import { createWorkbenchTabs } from "../workbench/tabs";
import { FilesIcon, SearchIcon } from "../workbench/icons";
import type { PanelView, SidebarView, StatusItem } from "../workbench/types";
import QuickOpen from "./QuickOpen";
import SearchPanel from "./SearchPanel";
import { listProjectFiles } from "./project-files";
import { IDE_TEMPLATES, type IdeTemplate } from "./templates";

declare global {
  var __preferLocalRolldown: boolean | undefined;
}

globalThis.__preferLocalRolldown = true;

const logger = getLogger(["bolo", "site-landing", "subsite", "ide"]);

type BootState = "booting" | "ready" | "error";
type ProjectState = "picking" | "installing" | "ready" | "error";

const statusLabels: Record<ProjectState, string> = {
  picking: "choose template",
  installing: "installing",
  ready: "ready",
  error: "error",
};

const statusDotStyles: Record<ProjectState, string> = {
  picking: "bg-muted",
  installing: "bg-[var(--accent)] animate-pulse",
  ready: "bg-[var(--success)]",
  error: "bg-[var(--danger)]",
};

const templateToTree = (files: Record<string, string>): FileSystemTree => {
  const tree: FileSystemTree = {};
  for (const [path, contents] of Object.entries(files)) {
    const parts = path.split("/");
    let node = tree;
    for (const part of parts.slice(0, -1)) {
      const existing = node[part];
      if (existing && "directory" in existing) {
        node = existing.directory;
      } else {
        const directory: FileSystemTree = {};
        node[part] = { directory };
        node = directory;
      }
    }
    node[parts[parts.length - 1]!] = { file: { contents } };
  }
  return tree;
};

const fileName = (path: string) => path.split("/").filter(Boolean).pop() ?? path;
const codeTabId = (path: string) => `code:${path}`;

export default function IdeApp() {
  const [bootState, setBootState] = createSignal<BootState>("booting");
  const [projectState, setProjectState] = createSignal<ProjectState>("picking");
  const [bootError, setBootError] = createSignal<string | null>(null);
  const [installStep, setInstallStep] = createSignal("writing project files");
  const [previewUrl, setPreviewUrl] = createSignal<string | null>(null);
  const [documents, setDocuments] = createSignal<EditorDocument[]>([]);
  const [lines, setLines] = createSignal<string[]>([]);
  const [inputValue, setInputValue] = createSignal("");
  const [replActive, setReplActive] = createSignal(false);
  const [dirtyPaths, setDirtyPaths] = createSignal<string[]>([]);
  const [projectFiles, setProjectFiles] = createSignal<string[]>([]);
  const [quickOpenVisible, setQuickOpenVisible] = createSignal(false);
  const [runningCommand, setRunningCommand] = createSignal<string | null>(null);
  const [templateName, setTemplateName] = createSignal<string | null>(null);
  const tabs = createWorkbenchTabs();
  let container: BrowserContainer | undefined;
  let currentProcess: ReturnType<BrowserContainer["spawn"]> | null = null;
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
      docs.some((d) => d.path === path) ? docs : [...docs, { path, contents }],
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
        logger.error("editor write failed", {
          error: err instanceof Error ? err.message : String(err),
        });
      },
    );
  };

  const handleSave = (path: string, contents: string) => {
    if (!container) return;
    setDirtyPaths((prev) => prev.filter((p) => p !== path));
    void container.fs.writeFile(path, contents).catch((err: unknown) => {
      logger.error("editor save failed", {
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

  const reportFailure = (err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    setBootError(message);
    appendLine(`\x1b[31m${message}\x1b[0m\r\n`);
    logger.error("ide setup failed", { error: message });
    setProjectState("error");
    if (!container) setBootState("error");
  };

  const selectTemplate = async (template: IdeTemplate) => {
    if (!container) return;
    try {
      setBootError(null);
      setTemplateName(template.name);
      setProjectState("installing");
      setInstallStep("writing project files");
      appendLine(`\x1b[2mCreating project from template: ${template.name}\x1b[0m\r\n`);
      await container.mount(templateToTree(template.files));
      stopProjectWatch ??= getBootedVfs().watch("**", () => {
        if (refreshTimer) clearTimeout(refreshTimer);
        refreshTimer = setTimeout(() => void refreshProjectFiles(), 300);
      }).close;
      await refreshProjectFiles();
      await openFile(`${container.workdir}/${template.entry}`).catch(() => {});
      setInstallStep("installing npm dependencies");
      const installExit = await runCommand("npm", ["install"], true);
      if (installExit !== 0) throw new Error(`npm install exited with code ${installExit}`);
      setInstallStep("starting the dev server");
      const previewServers = await startPreviewServers(getBootedVfs(), rootPath());
      if (template.kind === "vite") await runCommand("npm", ["run", "dev"], true);
      else appendLine("\x1b[2mNext dev server mounted at /__next/\x1b[0m\r\n");
      setInstallStep("waiting for the first preview render");
      setPreviewUrl(await waitForPreview(previewServers, template.previewBase));
      appendLine(
        "\x1b[2mReady. Try editing the open file, Ctrl+P quick open, or `node src/App.tsx` in the terminal.\x1b[0m\r\n",
      );
      setProjectState("ready");
    } catch (err) {
      reportFailure(err);
    }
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
        container = await bootSubsite("ide");
        setBootState("ready");
      } catch (err) {
        reportFailure(err);
      }
    })();
  });

  const templatePicker = () => (
    <div data-panel="templates" class="grid h-full min-h-0 place-items-center overflow-auto p-8">
      <div class="grid w-full max-w-4xl gap-10 md:grid-cols-[1fr_380px]">
        <div class="flex flex-col justify-center">
          <div class="mb-3 flex items-center gap-2 text-[var(--accent)]">
            <span class="font-mono text-[13px]">{`</>`}</span>
            <span class="text-[11px] font-semibold uppercase tracking-[0.16em]">bolo IDE</span>
          </div>
          <h1 class="mb-3 text-4xl font-semibold tracking-[-0.04em] text-[var(--fg)]">
            Build and inspect an app entirely in your browser.
          </h1>
          <p class="mb-7 max-w-xl text-[13.5px] leading-6 text-muted">
            A real project workspace with files, editor tabs, shell commands, live preview, quick
            open and searchable source — powered by the browser-native Node runtime.
          </p>
          <div class="grid max-w-xl grid-cols-3 gap-2 text-[11.5px] text-muted">
            <div class="rounded border border-border bg-[var(--surface)] p-3">
              Ctrl+P quick open
            </div>
            <div class="rounded border border-border bg-[var(--surface)] p-3">
              live browser preview
            </div>
            <div class="rounded border border-border bg-[var(--surface)] p-3">
              Node-compatible terminal
            </div>
          </div>
        </div>
        <div class="flex flex-col justify-center gap-3">
          <div>
            <h2 class="text-[13px] font-semibold text-[var(--fg)]">Start a project</h2>
            <p class="mt-1 text-[12px] text-muted">
              Dependencies install inside the browser runtime.
            </p>
          </div>
          {IDE_TEMPLATES.map((template) => (
            <button
              type="button"
              data-template={template.id}
              disabled={projectState() !== "picking"}
              class="group rounded-md border border-border bg-[var(--surface)] p-4 text-left transition-colors disabled:cursor-wait disabled:opacity-50 hover:border-[var(--accent)] hover:bg-[color-mix(in_srgb,var(--fg)_4%,transparent)]"
              onClick={() => void selectTemplate(template)}
            >
              <span class="flex items-center justify-between gap-3">
                <span class="text-[13px] font-medium text-[var(--fg)]">{template.name}</span>
                <span class="text-muted transition-transform group-hover:translate-x-0.5">→</span>
              </span>
              <span class="mt-1 block text-[12px] leading-5 text-muted">
                {template.description}
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );

  const installingPanel = () => {
    const steps = [
      "writing project files",
      "installing npm dependencies",
      "starting the dev server",
      "waiting for the first preview render",
    ];
    const activeIndex = () => Math.max(0, steps.indexOf(installStep()));
    return (
      <div data-panel="ide-installing" class="grid h-full place-items-center overflow-auto p-8">
        <div class="w-full max-w-md rounded-lg border border-border bg-[var(--surface)] p-5">
          <div class="flex items-center gap-3">
            <span class="size-4 animate-spin rounded-full border-2 border-[var(--accent)] border-t-transparent" />
            <div>
              <h2 class="text-[15px] font-semibold text-[var(--fg)]">
                Preparing {templateName() ?? "the project"}
              </h2>
              <p class="mt-0.5 text-[12px] text-muted">
                The first run installs packages and boots the dev server inside the browser.
              </p>
            </div>
          </div>
          <div class="mt-5 space-y-2.5">
            {steps.map((step, index) => (
              <div class="flex items-center gap-2.5 text-[12px]">
                <span
                  class={`size-2 rounded-full ${
                    index < activeIndex()
                      ? "bg-[var(--success)]"
                      : index === activeIndex()
                        ? "animate-pulse bg-[var(--accent)]"
                        : "bg-muted opacity-35"
                  }`}
                />
                <span class={index <= activeIndex() ? "text-[var(--fg)]" : "text-muted opacity-55"}>
                  {step}
                </span>
              </div>
            ))}
          </div>
          <p class="mt-5 rounded border border-border bg-[var(--surface-2)] px-3 py-2 font-mono text-[11px] text-muted">
            {installStep()}…
          </p>
        </div>
      </div>
    );
  };

  const errorPanel = () => (
    <div data-panel="ide-error" class="grid h-full place-items-center p-8">
      <div class="w-full max-w-md rounded-lg border border-[var(--danger)] bg-[var(--surface)] p-5">
        <h2 class="text-[15px] font-semibold text-[var(--danger)]">The IDE could not start</h2>
        <p class="mt-2 whitespace-pre-wrap text-[12.5px] leading-5 text-muted">
          {bootError() ?? "An unknown runtime error occurred."}
        </p>
        <div class="mt-4 flex gap-2">
          <button
            type="button"
            class="rounded bg-[var(--accent)] px-3 py-1.5 text-[12px] font-medium text-white"
            onClick={() => globalThis.location.reload()}
          >
            Reload to retry
          </button>
          <button
            type="button"
            class="rounded border border-border px-3 py-1.5 text-[12px] text-[var(--fg)]"
            onClick={() => {
              setBootError(null);
              setProjectState("picking");
            }}
          >
            Back to templates
          </button>
        </div>
      </div>
    </div>
  );

  const explorerView: SidebarView = {
    id: "explorer",
    title: "Explorer",
    icon: <FilesIcon class="size-5" />,
    width: 260,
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
    width: 300,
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
          disabled={projectState() !== "ready"}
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
          <span class={`size-2 rounded-full ${statusDotStyles[projectState()]}`} />
          <span>{statusLabels[projectState()]}</span>
        </span>
      ),
    },
    {
      id: "running-command",
      side: "left",
      render: () => (
        <Show when={runningCommand()}>
          <span data-running-command class="max-w-64 truncate font-mono text-[10.5px]">
            {runningCommand()}
          </span>
        </Show>
      ),
    },
    {
      id: "workspace",
      side: "left",
      render: () => (
        <span class="hidden text-muted md:inline">{templateName() ?? "workspace"}</span>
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

  const picking = () => projectState() === "picking" || bootState() === "booting";
  const errored = () => projectState() === "error" || bootState() === "error";

  return (
    <WorkbenchShell
      subsite="ide"
      chrome="ide"
      panels={["file-tree", "editor", "preview", "terminal"]}
      bootState={bootState()}
      attrs={{ "data-project-state": projectState }}
      titlebar={{
        title: templateName() ?? "bolo IDE",
        subtitle: "browser-native workspace",
        renderCenter: quickOpenButton,
      }}
      sidebar={[explorerView, searchView]}
      tabs={tabs}
      right={{ id: "preview", title: "Preview", render: () => <Preview url={previewUrl()} /> }}
      bottom={bottomPanels}
      status={statusItems}
      placeholder={
        picking()
          ? templatePicker()
          : projectState() === "installing"
            ? installingPanel()
            : errored()
              ? errorPanel()
              : null
      }
    />
  );
}
