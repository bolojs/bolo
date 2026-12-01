/** @jsxImportSource solid-js */
import "../../demo/client-globals";
import { createEffect, createSignal, onMount } from "solid-js";
import { getLogger } from "@bolojs/log/browser";
import type { BrowserContainer, ReplResult } from "@bolojs/runtime";
import { bootSubsite } from "../shared/boot";
import { installSwErrorTracking, observePreviewUrl } from "../shared/sw-handlers";
import { splitShellWords } from "../shared/shell-words";
import Terminal from "../ui/Terminal";
import Editor, { type EditorDocument } from "../ui/Editor";
import Preview from "../ui/Preview";
import SplitPane from "../ui/SplitPane";

declare global {
  var __preferLocalRolldown: boolean | undefined;
}

// See Demo.tsx: the esm.sh-hosted rolldown build panics in real browsers, so
// opt into the same-origin bundled dependency.
globalThis.__preferLocalRolldown = true;

const logger = getLogger(["bolo", "site-landing", "sandbox"]);

type BootState = "booting" | "ready" | "error";
type TerminalTab = "script" | "repl";

const statusLabels: Record<BootState, string> = {
  booting: "booting…",
  ready: "ready",
  error: "error",
};

const statusDotStyles: Record<BootState, string> = {
  booting: "bg-muted animate-pulse",
  ready: "bg-[var(--success)]",
  error: "bg-[var(--danger)]",
};

const EDITOR_PATH = "/home/web/index.js";

const STARTER_FILES: Record<string, string> = {
  "package.json": JSON.stringify({ name: "bolo-sandbox", private: true, type: "module" }, null, 2),
  "index.js":
    'console.log("Hello from the bolo sandbox");\nconsole.log("node " + process.version);\n',
  "chalk-demo.js":
    'import chalk from "chalk";\nconsole.log("chalk says " + chalk.green("hello"));\n',
  "server.js":
    'import { createServer } from "node:http";\n\nconst server = createServer((_req, res) => {\n  res.writeHead(200, { "content-type": "text/plain" });\n  res.end("hello from the sandbox server");\n});\nserver.listen(3000, () => console.log("sandbox server listening on 3000"));\n',
};

interface ExampleChip {
  label: string;
  tab: TerminalTab;
  command: string;
  note: string;
}

const CHIPS: ExampleChip[] = [
  { label: "Run index.js", tab: "script", command: "node index.js", note: "run a script" },
  { label: "Install chalk", tab: "script", command: "npm install chalk", note: "npm install" },
  { label: "Try chalk", tab: "script", command: "node chalk-demo.js", note: "use the package" },
  { label: "Start HTTP server", tab: "script", command: "node server.js", note: "http server" },
  {
    label: "REPL: open a function",
    tab: "repl",
    command: "const twice = (n) => {",
    note: "repl continuation",
  },
];

export default function SandboxApp() {
  const [bootState, setBootState] = createSignal<BootState>("booting");
  const [tab, setTab] = createSignal<TerminalTab>("script");
  const [previewUrl, setPreviewUrl] = createSignal<string | null>(null);
  const [previewHidden, setPreviewHidden] = createSignal(false);
  const [scriptLines, setScriptLines] = createSignal<string[]>([]);
  const [replLines, setReplLines] = createSignal<string[]>([]);
  const [replStarted, setReplStarted] = createSignal(false);
  const [scriptInput, setScriptInput] = createSignal({ value: "", trigger: 0 });
  const [replInput, setReplInput] = createSignal({ value: "", trigger: 0 });
  const [documents, setDocuments] = createSignal<EditorDocument[]>([
    { path: EDITOR_PATH, contents: STARTER_FILES["index.js"] ?? "" },
  ]);
  let container: BrowserContainer | undefined;
  let replStartPromise: Promise<void> | null = null;
  let currentProcess: ReturnType<BrowserContainer["spawn"]> | null = null;

  const appendScript = (s: string) => setScriptLines((prev) => [...prev, s]);
  const appendRepl = (s: string) => setReplLines((prev) => [...prev, s]);
  let scriptOutputMidline = false;

  const runToCompletion = async (proc: ReturnType<BrowserContainer["spawn"]>) => {
    const reader = proc.output.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        appendScript(value);
        scriptOutputMidline = !/[\r\n]$/.test(value);
      }
    } finally {
      reader.releaseLock();
    }
    return proc.exit;
  };

  const runScriptCommand = async (line: string) => {
    if (!container) return;
    const [command, ...args] = splitShellWords(line);
    if (!command) return;
    // The terminal already echoes the submitted line at the prompt — a
    // second dim echo here would print every command twice.
    try {
      const proc = container.spawn(command, args);
      currentProcess = proc;
      scriptOutputMidline = false;
      const exitCode = await runToCompletion(proc);
      appendScript(`${scriptOutputMidline ? "\r\n" : ""}\x1b[2mexit ${exitCode}\x1b[0m\r\n`);
      scriptOutputMidline = false;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      appendScript(`\x1b[31m${message}\x1b[0m\r\n`);
      if (/not supported|unsupported|unimplemented|missing export/i.test(message)) {
        appendScript(
          "\x1b[2mCompatibility note: this Node.js API or package shape is not supported by bolo yet. See /docs/compat/.\x1b[0m\r\n",
        );
      }
    } finally {
      currentProcess = null;
    }
  };

  const startRepl = (): Promise<void> => {
    if (!container) return Promise.resolve();
    replStartPromise ??= (async () => {
      appendRepl("\x1b[2mStarting Node.js REPL…\x1b[0m\r\n");
      await container?.startRepl();
      appendRepl('\x1b[2mWelcome to Node.js REPL. Type ".exit" to leave.\x1b[0m\r\n');
      setReplStarted(true);
    })().catch((err: unknown) => {
      replStartPromise = null;
      throw err;
    });
    return replStartPromise;
  };

  const submitReplLine = async (line: string): Promise<{ continuation?: boolean } | void> => {
    if (!container) return;
    if (line.trim() === ".exit") {
      container.exitRepl();
      setReplStarted(false);
      replStartPromise = null;
      appendRepl("\r\n\x1b[2mREPL closed. Switch back anytime.\x1b[0m\r\n");
      return;
    }
    const result: ReplResult = await container.evalRepl(line);
    if (result.error) {
      appendRepl(`\x1b[31m${result.error}\x1b[0m\r\n`);
    } else if (result.value !== undefined) {
      appendRepl(`${result.value}\r\n`);
    }
    return result.continuation ? { continuation: true } : {};
  };

  const switchTab = (next: TerminalTab) => {
    setTab(next);
    if (next === "repl")
      void startRepl().catch((err: unknown) => {
        logger.error("repl start failed", {
          error: err instanceof Error ? err.message : String(err),
        });
      });
  };

  const runChip = (chip: ExampleChip) => {
    if (tab() !== chip.tab) switchTab(chip.tab);
    if (chip.tab === "script") {
      setScriptInput((prev) => ({ value: chip.command, trigger: prev.trigger + 1 }));
    } else {
      // Wait for the REPL terminal to mount and the session to start before
      // injecting; the input effect fires on the signal change either way,
      // and evalRepl queues behind startRepl via the container.
      void startRepl()
        .catch(() => {})
        .finally(() =>
          setReplInput((prev) => ({ value: chip.command, trigger: prev.trigger + 1 })),
        );
    }
  };

  onMount(() => {
    installSwErrorTracking();
    (async () => {
      try {
        container = await bootSubsite("sandbox");
        observePreviewUrl(container, setPreviewUrl);
        await container.mount(
          Object.fromEntries(
            Object.entries(STARTER_FILES).map(([name, contents]) => [name, { file: { contents } }]),
          ),
        );
        appendScript(
          "\x1b[2mWelcome to the bolo sandbox. Pick an example below or type a command.\x1b[0m\r\n",
        );
        setBootState("ready");
      } catch (err) {
        logger.error("sandbox boot failed", {
          error: err instanceof Error ? err.message : String(err),
        });
        setBootState("error");
      }
    })();
  });

  // A new server announcement re-shows the preview even if a previous one
  // was dismissed.
  let lastPreviewUrl: string | null = null;
  createEffect(() => {
    const url = previewUrl();
    if (url !== lastPreviewUrl) {
      lastPreviewUrl = url;
      setPreviewHidden(false);
    }
  });

  const writeEditorFile = (path: string, contents: string) => {
    setDocuments((docs) => docs.map((doc) => (doc.path === path ? { ...doc, contents } : doc)));
    void container?.fs.writeFile(path, contents).catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      appendScript(`\x1b[31mCould not save ${path}: ${message}\x1b[0m\r\n`);
    });
  };

  const runEditorFile = () => {
    if (bootState() !== "ready") return;
    if (tab() !== "script") switchTab("script");
    setScriptInput((prev) => ({ value: "node index.js", trigger: prev.trigger + 1 }));
  };

  const editorPane = () => (
    <section
      data-panel="editor"
      class="flex h-full min-h-0 flex-col overflow-hidden border-r border-border"
    >
      <div class="flex h-9 shrink-0 items-center gap-2 border-b border-border px-3">
        <span class="font-mono text-[11.5px] text-muted">index.js</span>
        <button
          type="button"
          data-run-editor
          disabled={bootState() !== "ready"}
          class="ml-auto rounded-md bg-[var(--accent)] px-2.5 py-1 text-[11.5px] font-medium leading-none text-white transition-opacity hover:opacity-90 disabled:opacity-40"
          onClick={runEditorFile}
        >
          Run
        </button>
      </div>
      <div class="min-h-0 flex-1 overflow-hidden">
        <Editor
          documents={documents()}
          activePath={EDITOR_PATH}
          showTabs={false}
          onSelect={() => {}}
          onClose={() => {}}
          onChange={writeEditorFile}
          onSave={writeEditorFile}
        />
      </div>
    </section>
  );

  const terminal = () => {
    const active = tab();
    return (
      <Terminal
        lines={active === "script" ? scriptLines() : replLines()}
        disabled={bootState() !== "ready" || (active === "repl" && !replStarted())}
        inputValue={active === "script" ? scriptInput().value : replInput().value}
        focusTrigger={active === "script" ? scriptInput().trigger : replInput().trigger}
        prompt={active === "script" ? "\x1b[36m~/project\x1b[0m $ " : "\x1b[36m>\x1b[0m "}
        onSubmit={(line) => (active === "script" ? runScriptCommand(line) : submitReplLine(line))}
        onInterrupt={() => {
          // ^C targets the visible terminal — a script running in the other
          // tab isn't killed from the REPL tab.
          if (active === "script") currentProcess?.kill();
        }}
      />
    );
  };

  return (
    <div
      data-subsite="sandbox"
      data-panels="editor terminal"
      data-boot-state={bootState()}
      data-terminal-tab={tab()}
      class="flex h-full min-h-0 flex-col overflow-hidden"
    >
      <div class="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-[var(--surface-2)] shadow-sm">
        {/* Panel header: session tabs on the left, cwd + runtime status + preview toggle on the right. */}
        <header class="flex h-9 shrink-0 items-center gap-2 border-b border-border bg-[color-mix(in_srgb,var(--fg)_3%,transparent)] px-2">
          <div role="tablist" aria-label="Terminal mode" class="flex items-center">
            {(["script", "repl"] as const).map((name) => (
              <button
                type="button"
                role="tab"
                aria-selected={tab() === name}
                data-tab={name}
                class="rounded-md px-2.5 py-1 text-[12px] leading-none transition-colors"
                classList={{
                  "bg-[var(--surface-2)] text-[var(--fg)] shadow-sm": tab() === name,
                  "border-transparent text-muted hover:text-[var(--fg)]": tab() !== name,
                }}
                onClick={() => switchTab(name)}
              >
                {name === "script" ? "Script" : "REPL"}
              </button>
            ))}
          </div>
          <span class="ml-auto hidden items-center font-mono text-[11px] leading-none text-muted sm:flex">
            ~/project
          </span>
          <span class="ml-auto flex items-center gap-1.5 text-[11px] leading-none text-muted sm:ml-0">
            <span
              class={`size-1.5 rounded-full transition-colors duration-500 ${statusDotStyles[bootState()]}`}
            />
            <span>{statusLabels[bootState()]}</span>
          </span>
          {previewUrl() && (
            <button
              type="button"
              data-preview-toggle
              class="rounded border border-border px-1.5 py-0.5 text-[11px] leading-none text-muted transition-colors hover:border-[var(--accent)] hover:text-[var(--fg)]"
              onClick={() => setPreviewHidden((v) => !v)}
            >
              {previewHidden() ? "Show preview" : "Hide preview"}
            </button>
          )}
        </header>

        <div class="flex min-h-0 flex-1 overflow-hidden">
          <SplitPane
            direction="row"
            initialRatio={0.46}
            min={0.28}
            max={0.68}
            dataPanel="editor-terminal"
            first={editorPane()}
            second={
              previewUrl() && !previewHidden() ? (
                <SplitPane
                  direction="column"
                  initialRatio={0.58}
                  dataPanel="terminal-preview"
                  first={terminal()}
                  second={<Preview url={previewUrl()} />}
                />
              ) : (
                terminal()
              )
            }
          />
        </div>

        {/* Example strip, attached to the card's bottom edge. */}
        <footer class="flex h-9 shrink-0 items-center gap-0.5 overflow-x-auto border-t border-border bg-[color-mix(in_srgb,var(--fg)_3%,transparent)] px-2">
          {CHIPS.map((chip) => (
            <button
              type="button"
              class="flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-[11.5px] leading-none text-muted transition-colors hover:bg-[color-mix(in_srgb,var(--fg)_6%,transparent)] hover:text-[var(--fg)] disabled:opacity-40"
              disabled={bootState() !== "ready"}
              title={chip.note}
              onClick={() => runChip(chip)}
            >
              <span aria-hidden="true" class="text-[8px]">
                ▸
              </span>
              {chip.label}
            </button>
          ))}
        </footer>
      </div>
    </div>
  );
}
