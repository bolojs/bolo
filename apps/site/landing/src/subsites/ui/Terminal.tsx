/** @jsxImportSource solid-js */
import { createEffect, createSignal, onCleanup, onMount } from "solid-js";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { Readline } from "xterm-readline";
import "@xterm/xterm/css/xterm.css";

interface Props {
  lines: string[];
  disabled: boolean;
  onSubmit(commandLine: string): void | Promise<{ continuation?: boolean } | void>;
  /** Ctrl+C while a submission is in flight — the caller kills the
   * foreground process (Process.kill); the unwinding submit reprints the
   * prompt. With nothing in flight the input line is just cancelled. */
  onInterrupt?(): void;
  inputValue?: string;
  focusTrigger?: number;
  /** Prompt written before each read. ANSI escapes allowed. */
  prompt?: string;
  /** Force a dark terminal surface inside a light product theme. */
  dark?: boolean;
}

const INPUT_TYPE_TEXT = 0;
const INPUT_TYPE_ENTER = 18;

interface ReadlineInternals {
  readKey(input: { inputType: number; data: string[] }): void;
  activeRead?: unknown;
}

/** Native terminals do not embolden input; synthesized bold also changes
   * glyph advance in variable fonts and breaks xterm's cell measurement. */
const plainHighlighter = {
  highlight(line: string) {
    return line;
  },
  highlightPrompt(prompt: string) {
    return prompt;
  },
  highlightChar() {
    return false;
  },
};

/**
 * xterm surface used by the catalog shells.
 *
 * Input is deliberately readline-based rather than hand-drawn cursor math:
 * wrapped and multiline input, Unicode widths, paste, history and resize
 * behavior are terminal emulation problems xterm-readline already solves.
 * bolo process handles do not expose stdin yet, so the UI reads one command
 * at a time and honestly refuses typeahead while a command is running.
 */
export default function Terminal(props: Props) {
  let container!: HTMLDivElement;
  let xterm: XTerm | undefined;
  let fitAddon: FitAddon | undefined;
  let readline: Readline | undefined;

  let opened = false;
  let outQueue: string[] = [];
  let mirror!: HTMLDivElement;
  let mirrored = "";
  let disposed = false;
  let readActive = false;
  let running = 0;
  let continuation = false;
  let readController: AbortController | undefined;
  const queuedInjections: string[] = [];
  const [busy, setBusy] = createSignal(false);

  const stripAnsi = (s: string) =>
    s
      .replace(/\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g, "")
      .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "");

  const write = (s: string) => {
    if (mirror) {
      mirrored = (mirrored + stripAnsi(s)).slice(-100_000);
      mirror.textContent = mirrored;
    }
    if (!opened) {
      outQueue.push(s);
      return;
    }
    readline?.write(s);
  };

  const promptFor = () => props.prompt ?? "> ";

  /** Resolve a CSS color expression to a concrete rgb()/hex string via the
   * computed style of a probe node. xterm parses theme colors on a detached
   * canvas, which can handle rgb()/hex but not color-mix() on every browser
   * version we support. */
  const resolveColor = (css: string, fallback: string) => {
    const probe = document.createElement("span");
    probe.style.display = "none";
    probe.style.color = css;
    container.append(probe);
    const resolved = getComputedStyle(probe).color;
    probe.remove();
    return resolved || fallback;
  };

  const buildTheme = () => {
    const style = getComputedStyle(container);
    const bg = style.getPropertyValue("--surface-2").trim() || "#0a0a0a";
    const fg = style.getPropertyValue("--fg").trim();
    const accent = style.getPropertyValue("--accent").trim();
    const muted = style.getPropertyValue("--muted").trim();
    const danger = style.getPropertyValue("--danger").trim();
    const success = style.getPropertyValue("--success").trim();
    const accentDim = style.getPropertyValue("--accent-dim").trim();

    return {
      background: resolveColor(bg, bg || "#0a0a0a"),
      foreground: fg,
      cursor: accent,
      selectionBackground: resolveColor(accentDim, accent || fg),
      black: resolveColor(`color-mix(in srgb, ${muted} 45%, ${bg})`, muted || fg),
      brightBlack: muted,
      red: danger,
      brightRed: danger,
      green: success,
      brightGreen: success,
      yellow: "#e3b341",
      brightYellow: "#e3b341",
      blue: accent,
      brightBlue: accent,
      magenta: "#bc8cff",
      brightMagenta: "#d2a8ff",
      cyan: "#39c5cf",
      brightCyan: "#56d4dd",
      white: fg,
      brightWhite: fg,
    };
  };

  const interrupt = () => {
    if (running > 0) {
      write("^C\r\n");
      props.onInterrupt?.();
    }
  };

  const executeLine = async (line: string) => {
    if (!line.trim()) return;
    if (line.trim() === "clear") {
      xterm?.clear();
      return;
    }
    running += 1;
    setBusy(true);
    try {
      const result = await props.onSubmit(line);
      continuation = result?.continuation ?? false;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      write(`\x1b[31m${message}\x1b[0m\r\n`);
      continuation = false;
    } finally {
      running -= 1;
      setBusy(running > 0);
    }
  };

  const startRead = () => {
    if (disposed || !opened || props.disabled || readActive || running > 0 || !readline) return;
    readActive = true;
    readController = new AbortController();
    const controller = readController;
    const prompt = continuation ? "\x1b[2m...\x1b[0m " : promptFor();
    readline
      .read(prompt, { signal: controller.signal })
      .then(async (line) => {
        if (readController === controller) readController = undefined;
        readActive = false;
        await executeLine(line);
        startRead();
        flushInjections();
      })
      .catch(() => {
        if (readController === controller) readController = undefined;
        readActive = false;
      });
    // Lines injected before this read started (e.g. an example's run command
    // queued while the terminal was still booting) would otherwise sit in the
    // queue forever — the only other flush happens after a read resolves.
    // Defer a tick so readline.read() has installed its key handler first.
    setTimeout(flushInjections, 0);
  };

  const flushInjections = () => {
    const next = queuedInjections[0];
    if (next === undefined || !readline) return;
    const internals = readline as unknown as ReadlineInternals;
    // Keys sent while xterm-readline is still printing the prompt are queued
    // internally and replayed once the input state exists, so this is safe at
    // any point after read() was called. With no read active at all the keys
    // would be dropped, so keep the line queued for the next startRead().
    if (!internals.activeRead) return;
    queuedInjections.shift();
    internals.readKey({ inputType: INPUT_TYPE_TEXT, data: [next] });
    internals.readKey({ inputType: INPUT_TYPE_ENTER, data: ["\r"] });
  };

  onMount(() => {
    // Use the platform's fixed-pitch UI font rather than the site variable
    // font. xterm measures character cells on canvas; variable-width/weight
    // font instances can report advances that do not match the rendered
    // glyphs, which shows up as visibly detached characters in input.
    const fontFamily =
      'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "DejaVu Sans Mono", monospace';

    xterm = new XTerm({
      convertEol: false,
      disableStdin: false,
      cursorBlink: true,
      cursorStyle: "block",
      fontFamily,
      fontSize: 13,
      lineHeight: 1.3,
      letterSpacing: 0,
      fontWeight: 400,
      fontWeightBold: 600,
      scrollback: 5000,
      scrollSensitivity: 1,
      smoothScrollDuration: 100,
      rightClickSelectsWord: true,
      macOptionIsMeta: true,
      theme: buildTheme(),
    });

    const themeObserver = new MutationObserver(() => {
      if (xterm) xterm.options.theme = buildTheme();
    });
    themeObserver.observe(document.documentElement, { attributeFilter: ["data-theme"] });

    fitAddon = new FitAddon();
    readline = new Readline();
    readline.setHighlighter(plainHighlighter);
    readline.setCtrlCHandler(interrupt);
    xterm.loadAddon(fitAddon);
    xterm.loadAddon(readline);

    const openWhenFontReady = async () => {
      const timeout = new Promise((resolve) => setTimeout(resolve, 2000));
      try {
        await Promise.race([
          Promise.all([document.fonts.ready, document.fonts.ready]),
          timeout,
        ]);
      } catch {
        // Missing font still mounts — the fallback stack renders.
      }
      if (disposed || !xterm) return;
      xterm.open(container);
      opened = true;
      for (const s of outQueue) readline?.write(s);
      outQueue = [];
      fitAddon?.fit();
      startRead();
      void document.fonts.ready.then(() => {
        if (!disposed) fitAddon?.fit();
      });
    };
    void openWhenFontReady();

    let written = 0;
    createEffect(() => {
      const lines = props.lines;
      if (lines.length < written) {
        xterm?.clear();
        written = 0;
      }
      for (let i = written; i < lines.length; i++) {
        const line = lines[i];
        if (line !== undefined) write(line);
      }
      written = lines.length;
    });

    createEffect(() => {
      if (!props.disabled) startRead();
    });

    createEffect(() => {
      const value = props.inputValue;
      props.focusTrigger;
      if (!value) return;
      queuedInjections.push(value);
      flushInjections();
      if (opened) xterm?.focus();
    });

    const ro = new ResizeObserver(() => fitAddon?.fit());
    ro.observe(container);

    onCleanup(() => {
      disposed = true;
      readController?.abort();
      ro.disconnect();
      themeObserver.disconnect();
      readline?.dispose();
      xterm?.dispose();
    });
  });

  return (
    <section
      data-panel="terminal"
      class="flex min-h-0 flex-1 flex-col overflow-hidden"
      style={
        props.dark
          ? "--surface-2:#1e1e1e;--fg:#cccccc;--muted:#8b8b8b;--border:#3c3c3c;--accent:#007fd4;--accent-dim:rgba(0,127,212,0.2);--success:#4ec9b0;--danger:#f14c4c;color-scheme:dark"
          : undefined
      }
    >
      <div class="relative min-h-0 flex-1 overflow-hidden rounded-lg bg-[var(--surface-2)] p-2">
        {/* Padding must live on this wrapper, not the ref target — FitAddon measures the ref's own clientHeight. */}
        <div ref={container} aria-label="Terminal" class="h-full w-full overflow-hidden" />
        <div ref={mirror} data-terminal-buffer aria-hidden="true" class="hidden" />
        {busy() && (
          <button
            type="button"
            data-terminal-stop
            title="Kill the running command (Ctrl+C)"
            class="absolute right-3 top-3 z-10 rounded border border-border bg-[var(--surface-2)] px-2 py-1 text-[11px] leading-none text-muted transition-colors hover:border-[var(--danger)] hover:text-[var(--danger)]"
            onClick={interrupt}
          >
            stop
          </button>
        )}
      </div>
    </section>
  );
}
