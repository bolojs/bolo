import { useEffect, useRef } from "react";
import { Terminal as XTerm, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";

type Theme = "dark" | "light";

interface Props {
  lines: string[];
  disabled: boolean;
  theme: Theme;
  onSubmit(commandLine: string): void | Promise<void>;
}

const XTERM_THEME: Record<Theme, ITheme> = {
  dark: {
    background: "#131313",
    foreground: "#e2e2e2",
    cursor: "#e2e2e2",
    selectionBackground: "#353535",
  },
  light: {
    background: "#ffffff",
    foreground: "#1a1c1c",
    cursor: "#1a1c1c",
    selectionBackground: "#d6d6d6",
  },
};

/**
 * Interactive terminal for the app builder.
 *
 * Parity with the landing workbench terminal (apps/site/landing
 * src/subsites/ui/Terminal.tsx): full line editing (cursor movement,
 * Home/End/Delete, Ctrl+A/E/K/U/W/L), command history with a stashed
 * line, bracketed paste, ANSI-coloured echo of the submitted command and
 * a mirrored output buffer so the full scrollback stays inspectable.
 */
export default function Terminal({ lines, disabled, theme, onSubmit }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<XTerm | null>(null);
  const writtenRef = useRef(0);
  const disabledRef = useRef(disabled);
  const onSubmitRef = useRef(onSubmit);
  const prevDisabledRef = useRef(disabled);

  useEffect(() => {
    disabledRef.current = disabled;
    if (!disabled && prevDisabledRef.current) termRef.current?.write("\r\n$ ");
    prevDisabledRef.current = disabled;
  }, [disabled]);
  useEffect(() => {
    onSubmitRef.current = onSubmit;
  }, [onSubmit]);

  useEffect(() => {
    if (!hostRef.current) return;
    const term = new XTerm({
      convertEol: true,
      disableStdin: false,
      cursorBlink: true,
      fontSize: 12,
      scrollback: 2000,
      theme: XTERM_THEME[theme],
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(hostRef.current);
    fit.fit();
    termRef.current = term;

    let lineBuffer = "";
    let cursor = 0;
    let history: string[] = [];
    let historyIndex: number | null = null;
    let stashedLine = "";

    const write = (s: string) => term.write(s);
    const input = (s: string) => write(`\x1b[1m${s}\x1b[22m`);

    /** Replace the editable line wholesale and park the cursor at `pos`. */
    const setLine = (s: string, pos = s.length) => {
      const tail = lineBuffer.length - cursor;
      if (tail > 0) write(`\x1b[${tail}C`);
      for (let i = 0; i < lineBuffer.length; i++) write("\b \b");
      lineBuffer = s;
      input(s);
      const back = s.length - pos;
      if (back > 0) write(`\x1b[${back}D`);
      cursor = pos;
    };

    const insertText = (s: string) => {
      const after = lineBuffer.slice(cursor);
      lineBuffer = lineBuffer.slice(0, cursor) + s + after;
      cursor += s.length;
      if (after.length === 0) {
        input(s);
      } else {
        write(`\x1b[1m${s}${after}\x1b[22m\x1b[${after.length}D`);
      }
    };

    const moveCursor = (delta: number) => {
      const next = Math.max(0, Math.min(lineBuffer.length, cursor + delta));
      if (next === cursor) return;
      const d = next - cursor;
      write(d > 0 ? `\x1b[${d}C` : `\x1b[${-d}D`);
      cursor = next;
    };

    const backspace = () => {
      if (cursor === 0) return;
      const after = lineBuffer.slice(cursor);
      lineBuffer = lineBuffer.slice(0, cursor - 1) + after;
      cursor -= 1;
      write("\b\x1b[1m" + after + " \x1b[22m" + `\x1b[${after.length + 1}D`);
    };

    const deleteForward = () => {
      if (cursor >= lineBuffer.length) return;
      const after = lineBuffer.slice(cursor + 1);
      lineBuffer = lineBuffer.slice(0, cursor) + after;
      write(`\x1b[1m${after} \x1b[22m\x1b[${after.length + 1}D`);
    };

    const killWordBack = () => {
      const before = lineBuffer.slice(0, cursor);
      const kept = before.replace(/\S+\s*$/, "");
      if (kept.length === before.length) return;
      setLine(kept + lineBuffer.slice(cursor), kept.length);
    };

    const clearScreen = () => {
      write("\x1b[2J\x1b[H$ ");
      input(lineBuffer);
      const back = lineBuffer.length - cursor;
      if (back > 0) write(`\x1b[${back}D`);
    };

    const submitLine = async () => {
      const line = lineBuffer.trim();
      lineBuffer = "";
      cursor = 0;
      write("\r\n");
      if (line) {
        historyIndex = null;
        if (history[history.length - 1] !== line) history.push(line);
        if (line === "clear") {
          term.clear();
          write("$ ");
          return;
        }
        await onSubmitRef.current(line);
      }
      write("\r\n$ ");
    };

    term.onData((data) => {
      if (disabledRef.current) return;

      switch (data) {
        case "\r":
          void submitLine();
          return;
        case "\x7f":
          backspace();
          return;
        case "\x1b[A": // ArrowUp — history back
          if (history.length === 0) return;
          if (historyIndex === null) {
            stashedLine = lineBuffer;
            historyIndex = history.length - 1;
          } else {
            historyIndex = Math.max(0, historyIndex - 1);
          }
          setLine(history[historyIndex] ?? "");
          return;
        case "\x1b[B": // ArrowDown — history forward
          if (historyIndex === null) return;
          if (historyIndex >= history.length - 1) {
            historyIndex = null;
            const restored = stashedLine;
            stashedLine = "";
            setLine(restored);
            return;
          }
          historyIndex += 1;
          setLine(history[historyIndex] ?? "");
          return;
        case "\x1b[C":
          moveCursor(1);
          return;
        case "\x1b[D":
          moveCursor(-1);
          return;
        case "\x1b[H":
        case "\x1bOH":
        case "\x1b[1~":
          moveCursor(-lineBuffer.length);
          return;
        case "\x1b[F":
        case "\x1bOF":
        case "\x1b[4~":
          moveCursor(lineBuffer.length);
          return;
        case "\x1b[3~":
          deleteForward();
          return;
        case "\x01": // Ctrl+A
          moveCursor(-lineBuffer.length);
          return;
        case "\x05": // Ctrl+E
          moveCursor(lineBuffer.length);
          return;
        case "\x0b": // Ctrl+K — kill to end of line
          if (cursor >= lineBuffer.length) return;
          lineBuffer = lineBuffer.slice(0, cursor);
          write("\x1b[K");
          return;
        case "\x15": // Ctrl+U — kill to start of line
          setLine(lineBuffer.slice(cursor), 0);
          return;
        case "\x17": // Ctrl+W — kill word back
          killWordBack();
          return;
        case "\x0c": // Ctrl+L
          clearScreen();
          return;
        case "\x03": // Ctrl+C — copy selection, else cancel the line
          if (term.hasSelection()) {
            const selection = term.getSelection();
            if (selection) void navigator.clipboard?.writeText(selection).catch(() => {});
            return;
          }
          lineBuffer = "";
          cursor = 0;
          historyIndex = null;
          stashedLine = "";
          write("^C\r\n$ ");
          return;
        default:
          break;
      }

      if (data < " " && data !== "\t" && !data.includes("\n") && !data.includes("\r")) return;
      // Bracketed paste delivers a whole chunk; split it into submitted lines.
      const parts = data.split(/\r\n|\r|\n/);
      for (const [i, part] of parts.entries()) {
        if (i > 0) void submitLine();
        if (part) insertText(part);
      }
    });

    const resizeObserver = new ResizeObserver(() => fit.fit());
    resizeObserver.observe(hostRef.current);

    return () => {
      resizeObserver.disconnect();
      term.dispose();
      termRef.current = null;
      writtenRef.current = 0;
    };
  }, []);

  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    for (let i = writtenRef.current; i < lines.length; i++) {
      term.write(lines[i]!);
    }
    writtenRef.current = lines.length;
  }, [lines]);

  useEffect(() => {
    if (!termRef.current) return;
    termRef.current.options.theme = XTERM_THEME[theme];
  }, [theme]);

  return <div ref={hostRef} className="h-full min-h-0 overflow-hidden" />;
}
