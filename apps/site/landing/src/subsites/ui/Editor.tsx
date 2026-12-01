/** @jsxImportSource solid-js */
import { createEffect, onCleanup, onMount } from "solid-js";
import { Compartment, EditorState } from "@codemirror/state";
import {
  EditorView,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from "@codemirror/autocomplete";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { javascript } from "@codemirror/lang-javascript";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { json } from "@codemirror/lang-json";
import {
  HighlightStyle,
  bracketMatching,
  foldGutter,
  foldKeymap,
  indentOnInput,
  syntaxHighlighting,
} from "@codemirror/language";
import { tags } from "@lezer/highlight";
import type { Extension } from "@codemirror/state";

const highlightStyle = HighlightStyle.define([
  { tag: tags.keyword, color: "#9333ea" },
  { tag: [tags.string, tags.special(tags.string)], color: "#dc2626" },
  { tag: [tags.variableName, tags.propertyName], color: "#2563eb" },
  { tag: tags.comment, color: "#16a34a" },
]);

const darkHighlightStyle = HighlightStyle.define([
  { tag: tags.keyword, color: "#569cd6" },
  { tag: [tags.string, tags.special(tags.string)], color: "#ce9178" },
  { tag: [tags.variableName, tags.propertyName], color: "#9cdcfe" },
  { tag: tags.comment, color: "#6a9955" },
  { tag: [tags.number, tags.bool, tags.null], color: "#b5cea8" },
  { tag: [tags.typeName, tags.className], color: "#4ec9b0" },
]);

const hostIsDark = (host: HTMLElement) => {
  const raw = getComputedStyle(host).getPropertyValue("--surface-2").trim();
  const hex = raw.match(/^#([0-9a-f]{6})$/i)?.[1];
  if (!hex) return false;
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.45;
};

export interface EditorDocument {
  path: string;
  contents: string;
}

interface Props {
  documents: EditorDocument[];
  activePath: string | null;
  onSelect(path: string): void;
  onClose(path: string): void;
  onChange(path: string, contents: string): void;
  /** Render the built-in document tab bar (default true). The workbench
   *  shell renders its own shared tab strip and passes false. */
  showTabs?: boolean;
  /** Paths whose in-editor buffer diverges from the saved file. */
  dirtyPaths?: string[];
  /** Ctrl/Cmd+S handler: flush the buffer for `path` to the runtime fs. */
  onSave?(path: string, contents: string): void;
}

/** Language support per file extension — Vite/VSCode parity. */
const languageFor = (path: string): Extension => {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  switch (ext) {
    case "ts":
    case "tsx":
    case "js":
    case "jsx":
    case "mjs":
    case "cjs":
      return javascript({
        typescript: ext === "ts" || ext === "tsx",
        jsx: ext === "tsx" || ext === "jsx",
      });
    case "css":
      return css();
    case "html":
    case "htm":
      return html();
    case "json":
      return json();
    default:
      return [];
  }
};

const buildTheme = (host: HTMLElement) => {
  const style = getComputedStyle(host);
  const fg = style.getPropertyValue("--fg").trim();
  const muted = style.getPropertyValue("--muted").trim();
  const accent = style.getPropertyValue("--accent").trim();
  const accentDim = style.getPropertyValue("--accent-dim").trim();

  return EditorView.theme({
    "&": { height: "100%", fontSize: "13px", backgroundColor: "transparent", color: fg },
    ".cm-scroller": { overflow: "auto", fontFamily: "var(--font-mono)" },
    ".cm-content": { padding: "14px" },
    ".cm-gutters": {
      backgroundColor: "transparent",
      color: muted,
      border: "none",
      paddingRight: "6px",
    },
    ".cm-activeLine": { backgroundColor: `color-mix(in srgb, ${accent} 8%, transparent)` },
    ".cm-activeLineGutter": { backgroundColor: "transparent", color: fg },
    ".cm-cursor": { borderLeftColor: accent },
    ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": {
      backgroundColor: `${accentDim} !important`,
    },
    "&.cm-focused": { outline: "none" },
    ".cm-line": { caretColor: accent },
    ".cm-matchingBracket": {
      backgroundColor: `color-mix(in srgb, ${accent} 16%, transparent)`,
      outline: `1px solid ${accent}`,
    },
    ".cm-selectionMatch": { backgroundColor: accentDim },
    ".cm-searchMatch": { backgroundColor: accentDim, outline: `1px solid ${accent}` },
    ".cm-searchMatch-selected": { backgroundColor: accent },
    ".cm-panels": { backgroundColor: "var(--surface)", color: fg, borderColor: "var(--border)" },
    ".cm-panel.cm-search": { padding: "8px 10px" },
    ".cm-tooltip": {
      backgroundColor: "var(--surface)",
      color: fg,
      border: "1px solid var(--border)",
    },
    ".cm-tooltip-autocomplete ul li[aria-selected]": { backgroundColor: accentDim, color: fg },
  });
};

const tabBase =
  "rounded-lg px-3 py-1 text-[12px] transition-colors duration-300 ease-[cubic-bezier(0.32,0.72,0,1)]";

export default function Editor(props: Props) {
  let host!: HTMLDivElement;
  let view: EditorView | undefined;
  const themeCompartment = new Compartment();

  const fileName = (path: string) => path.split("/").filter(Boolean).pop() ?? path;

  const buildState = (path: string, contents: string) =>
    EditorState.create({
      doc: contents,
      extensions: [
        languageFor(path),
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        highlightSpecialChars(),
        drawSelection(),
        dropCursor(),
        rectangularSelection(),
        indentOnInput(),
        bracketMatching(),
        closeBrackets(),
        autocompletion({ icons: false, closeOnBlur: true }),
        highlightSelectionMatches(),
        foldGutter({ openText: "▾", closedText: "▸" }),
        history(),
        keymap.of([
          // Ctrl/Cmd+S — StackBlitz/VSCode parity: flush the buffer to the fs
          // and clear the dirty marker.
          {
            key: "Mod-s",
            run: () => {
              props.onSave?.(path, view?.state.doc.toString() ?? contents);
              return true;
            },
          },
          ...closeBracketsKeymap,
          ...completionKeymap,
          ...foldKeymap,
          ...searchKeymap,
          indentWithTab,
          ...defaultKeymap,
          ...historyKeymap,
        ]),
        syntaxHighlighting(hostIsDark(host) ? darkHighlightStyle : highlightStyle),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            props.onChange(path, update.state.doc.toString());
          }
        }),
        themeCompartment.of(buildTheme(host)),
      ],
    });

  // One EditorState per open tab so history and cursor survive tab switches.
  const states = new Map<string, EditorState>();
  let loadedPath: string | null = null;

  onMount(() => {
    const active = props.activePath;
    if (active) {
      states.set(
        active,
        buildState(active, props.documents.find((d) => d.path === active)?.contents ?? ""),
      );
      loadedPath = active;
    }
    view = new EditorView({
      state: states.get(props.activePath ?? "") ?? buildState("", ""),
      parent: host,
    });

    const observer = new MutationObserver(() => {
      view?.dispatch({ effects: themeCompartment.reconfigure(buildTheme(host)) });
    });
    observer.observe(document.documentElement, { attributeFilter: ["data-theme"] });

    onCleanup(() => {
      observer.disconnect();
      view?.destroy();
    });
  });

  createEffect(() => {
    const active = props.activePath;
    const doc = props.documents.find((d) => d.path === active);
    if (!view || !active) return;
    if (active !== loadedPath) {
      if (!states.has(active)) {
        states.set(active, buildState(active, doc?.contents ?? ""));
      }
      loadedPath = active;
      view.setState(states.get(active)!);
      view.focus();
    }
    if (!doc) return;
    const current = view.state.doc.toString();
    if (doc.contents !== current) {
      // External writers (the vibe assistant, a scaffold install, a terminal
      // command) mutate the VFS without going through CodeMirror. Sync the
      // buffer while preserving the selection as far as the new length allows.
      view.dispatch({
        changes: { from: 0, to: current.length, insert: doc.contents },
      });
      states.set(active, view.state);
    }
  });

  return (
    <div data-panel="editor" class="flex h-full min-h-0 flex-col overflow-hidden">
      <div
        class="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border bg-[color-mix(in_srgb,var(--fg)_4%,transparent)] px-1.5 py-1"
        classList={{ hidden: props.showTabs === false }}
      >
        {props.documents.map((doc) => (
          <span class="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              data-editor-tab={doc.path}
              onClick={() => props.onSelect(doc.path)}
              class={`${tabBase} ${doc.path === props.activePath ? "bg-[var(--surface-2)] font-medium text-[var(--fg)] shadow-sm" : "text-muted hover:bg-[color-mix(in_srgb,var(--fg)_6%,transparent)]"}`}
            >
              {props.dirtyPaths?.includes(doc.path) ? (
                <span
                  data-dirty
                  class="mr-1 inline-block size-1.5 rounded-full bg-[var(--accent)]"
                />
              ) : null}
              {fileName(doc.path)}
            </button>
            <button
              type="button"
              aria-label={`Close ${fileName(doc.path)}`}
              onClick={() => props.onClose(doc.path)}
              class="rounded px-1 text-[11px] text-muted hover:text-[var(--fg)]"
            >
              ×
            </button>
          </span>
        ))}
      </div>
      <div class="min-h-0 flex-1 overflow-hidden" ref={host} />
    </div>
  );
}
