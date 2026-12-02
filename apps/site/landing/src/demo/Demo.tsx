/** @jsxImportSource solid-js */
import "./client-globals";
import { createSignal, onMount, Show } from "solid-js";
import { Shimmer } from "@shimmer-from-structure/solid";
import { catalogPreviewServers } from "../subsites/shared/boot";
import { boot, type BrowserContainer, type ReplResult } from "@bolojs/runtime";
import { getLogger } from "@bolojs/log/browser";
import { createE2eBridge } from "./e2e-bridge";
import Terminal from "../subsites/ui/Terminal";
import Editor from "./Editor";
import Preview from "../subsites/ui/Preview";
import EditorTabs, { type EditorTab } from "./EditorTabs";
import ScenarioPicker from "./ScenarioPicker";
import ChipMarquee from "./ChipMarquee";
import { defaultScenario, type QuickAction, type Scenario } from "./scenarios";

declare global {
  var __preferLocalRolldown: boolean | undefined;
}

const logger = getLogger(["bolo", "site-landing", "demo"]);

// @rolldown/browser is a same-origin bundled dependency of this app (unlike
// oxc-transform, which stays on esm.sh). The esm.sh-hosted build panics in
// real browsers — its WASI worker pool does `new Worker(new URL(...))` with
// no `{ type: 'module' }`, and classic workers can't load a cross-origin
// script — surfacing as a raw WASM "unreachable" trap (JavaScriptCore: hits
// this immediately on Safari/iOS; V8: printed as terminal output instead of
// throwing). See @bolojs/registry's bundle.ts for the CDN-fallback logic
// this flag opts out of.
globalThis.__preferLocalRolldown = true;

type BootState = "booting" | "installing" | "switching" | "ready" | "error";

const statusDotStyles: Record<BootState, string> = {
  booting: "bg-muted animate-pulse",
  installing: "bg-muted animate-pulse",
  switching: "bg-muted animate-pulse",
  ready: "bg-[var(--success)]",
  error: "bg-[var(--danger)]",
};

const statusLabels: Record<BootState, string> = {
  booting: "booting…",
  installing: "installing…",
  switching: "switching…",
  ready: "ready",
  error: "error",
};

interface Props {
  /** Opt-in E2E mode: exposes window.__browserbox for the Playwright suite. Never set on the marketing "/" route. */
  e2e?: boolean;
}

/** Chromium-engine detection, not brand detection: Chrome on iOS is still
 * WebKit, while desktop Edge/Brave/Opera use the Chromium engine we target. */
const isChromiumEngine = () =>
  /Chrome\//.test(navigator.userAgent) || /Chromium\//.test(navigator.userAgent);

export default function Demo(props: Props = {}) {
  const e2eMode =
    props.e2e ??
    (typeof location !== "undefined" && new URLSearchParams(location.search).has("e2e"));
  const [bootState, setBootState] = createSignal<BootState>("booting");
  const [lines, setLines] = createSignal<string[]>([]);
  const [activeScenario, setActiveScenario] = createSignal<Scenario>(defaultScenario);
  const [source, setSource] = createSignal(defaultScenario.files["index.ts"]);
  const [activeTab, setActiveTab] = createSignal<EditorTab>("code");
  const [previewUrl, setPreviewUrl] = createSignal<string | null>(null);
  const [inputValue, setInputValue] = createSignal("");
  const [focusInput, setFocusInput] = createSignal(0);
  const [replActive, setReplActive] = createSignal(false);
  let container: BrowserContainer | undefined;
  let currentProcess: ReturnType<BrowserContainer["spawn"]> | null = null;

  const appendLine = (s: string) => setLines((prev) => [...prev, s]);

  const runToCompletion = async (proc: ReturnType<BrowserContainer["spawn"]>) => {
    const reader = proc.output.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        appendLine(value);
      }
    } finally {
      reader.releaseLock();
    }
    return proc.exit;
  };

  const runCommand = async (command: string, args: string[]) => {
    if (!container) return;
    appendLine(`\r\n\x1b[2m~/demo $ ${[command, ...args].join(" ")}\x1b[0m\r\n`);
    const proc = container.spawn(command, args);
    currentProcess = proc;
    try {
      const exitCode = await runToCompletion(proc);
      appendLine(`\r\n\x1b[2mexit ${exitCode}\x1b[0m\r\n`);
    } finally {
      currentProcess = null;
    }
  };

  const bootScenario = async (scenario: Scenario) => {
    try {
      if (container) {
        setBootState("switching");
        await container.teardown();
        container = undefined;
      } else {
        setBootState("booting");
      }

      setLines([]);
      setInputValue("");
      setReplActive(false);
      setActiveScenario(scenario);
      setSource(scenario.files["index.ts"]);
      setActiveTab("code");
      setPreviewUrl(null);

      container = await boot({
        workdirName: "/home/web",
        swPath: "/sw.js",
        previewServers: catalogPreviewServers(),
      });
      container.on("server-ready", (_port, url) => setPreviewUrl(url));

      await container.mount({
        "package.json": { file: { contents: scenario.files["package.json"] } },
        "index.ts": { file: { contents: scenario.files["index.ts"] } },
      });

      setBootState("installing");
      appendLine("\x1b[2m~/demo $ npm install\x1b[0m\r\n");
      await runToCompletion(container.spawn("npm", ["install", "--ignore-scripts"]));

      setBootState("ready");

      if (e2eMode && container) {
        window.__browserbox?.setContainer(container);
      }
    } catch (e) {
      logger.error("boot failed", { error: e instanceof Error ? e.message : String(e) });
      setBootState("error");
    }
  };

  onMount(() => {
    if (e2eMode) {
      window.__browserbox ??= createE2eBridge();
    }
    bootScenario(defaultScenario);
  });

  const enterRepl = async () => {
    if (!container) return;
    await container.startRepl();
    appendLine('\r\n\x1b[2mWelcome to Node.js REPL. Type ".exit" to leave.\x1b[0m\r\n');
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
      appendLine(`\x1b[2m${result.error}\x1b[0m\r\n`);
    } else if (result.value !== undefined) {
      appendLine(`${result.value}\r\n`);
    }
    return result.continuation ? { continuation: true } : {};
  };

  const handleSubmit = async (line: string): Promise<{ continuation?: boolean } | void> => {
    setInputValue("");
    if (!container) return;
    if (replActive()) {
      return handleReplLine(line);
    }
    const trimmed = line.trim();
    if (!trimmed) return;
    const [command, ...args] = trimmed.split(/\s+/);
    if (!command) return;
    if (command === "node" && args.length === 0) {
      await enterRepl();
      return;
    }
    await container.fs.writeFile(`${container.workdir}/index.ts`, source());
    await runCommand(command, args);
  };

  const pasteCommand = (action: QuickAction) => {
    if (bootState() !== "ready") return;
    setInputValue([action.command, ...action.args].join(" "));
    setFocusInput((n) => n + 1);
  };

  return (
    <div class="demo-shell flex h-full min-h-0 flex-col gap-2 overflow-hidden">
      <div class="flex shrink-0 items-center justify-between rounded-xl border border-border bg-[var(--surface-2)] px-3 py-1.5">
        <ScenarioPicker
          active={activeScenario()}
          disabled={bootState() !== "ready"}
          onSelect={bootScenario}
        />
      </div>

      <section
        class="flex min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-[var(--surface-2)] shadow-sm"
        style={{ flex: "1.6 1 0%", "min-height": "160px" }}
      >
        <EditorTabs
          activeTab={activeTab()}
          servesHttp={activeScenario().servesHttp}
          fileName={Object.keys(activeScenario().files).find((f) => f !== "package.json")!}
          onSelect={setActiveTab}
        />
        <div class="min-h-0 flex-1 overflow-hidden" classList={{ hidden: activeTab() !== "code" }}>
          <Shimmer loading={bootState() === "booting"}>
            <Editor value={source()} onChange={setSource} />
          </Shimmer>
        </div>
        <div
          class="min-h-0 flex-1 overflow-hidden"
          classList={{ hidden: activeTab() !== "preview" }}
        >
          <Preview url={previewUrl()} />
        </div>
      </section>

      <div class="shrink-0">
        <ChipMarquee
          actions={activeScenario().quickActions}
          disabled={bootState() !== "ready"}
          onRun={pasteCommand}
        />
      </div>

      <section
        class="flex min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-[var(--surface-2)] shadow-sm"
        style={{ flex: "1 1 0%", "min-height": "100px" }}
      >
        <Shimmer loading={bootState() === "booting"}>
          <Terminal
            lines={lines()}
            disabled={bootState() !== "ready"}
            inputValue={inputValue()}
            focusTrigger={focusInput()}
            prompt={replActive() ? "\x1b[36m>\x1b[0m " : "\x1b[36m~/demo\x1b[0m $ "}
            onSubmit={handleSubmit}
            onInterrupt={() => currentProcess?.kill()}
          />
        </Shimmer>
      </section>

      <div
        class="flex shrink-0 items-center justify-between gap-3 text-[12px] leading-none text-muted"
        data-boot-state={bootState()}
      >
        <Show when={!isChromiumEngine()}>
          <div
            data-browser-support-notice
            class="rounded-md border border-[color-mix(in_srgb,var(--accent)_35%,transparent)] bg-[color-mix(in_srgb,var(--accent)_10%,transparent)] px-2 py-1 text-[11px] text-[color-mix(in_srgb,var(--fg)_88%,transparent)]"
          >
            Beta compatibility: bolo works best in Chrome. Other browsers are supported best-effort.
          </div>
        </Show>
        <span class="ml-auto flex items-center gap-2">
          <span
            class={`size-2 rounded-full transition-colors duration-500 ${statusDotStyles[bootState()]}`}
          />
          <span>{statusLabels[bootState()]}</span>
        </span>
      </div>
    </div>
  );
}
