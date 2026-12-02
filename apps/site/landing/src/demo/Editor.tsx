/** @jsxImportSource solid-js */
import { onCleanup, onMount } from "solid-js";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, highlightActiveLineGutter, keymap, lineNumbers } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { javascript } from "@codemirror/lang-javascript";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags } from "@lezer/highlight";

const lightHighlightStyle = HighlightStyle.define([
  { tag: tags.keyword, color: "var(--syntax-kw)" },
  { tag: [tags.string, tags.special(tags.string)], color: "var(--syntax-str)" },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: "var(--syntax-fn)" },
  { tag: [tags.number, tags.bool], color: "var(--syntax-num)" },
  { tag: tags.comment, color: "var(--syntax-com)" },
]);

interface Props {
  value: string;
  onChange(value: string): void;
}

const buildTheme = (host: HTMLElement) => {
  const style = getComputedStyle(host);
  const fg = style.getPropertyValue("--fg").trim();
  const muted = style.getPropertyValue("--muted").trim();
  const accent = style.getPropertyValue("--accent").trim();
  const accentDim = style.getPropertyValue("--accent-dim").trim();

  return EditorView.theme({
    "&": { height: "100%", fontSize: "13px", backgroundColor: "transparent", color: fg },
    ".cm-scroller": { overflow: "auto", fontFamily: "var(--font-code)", lineHeight: "1.85" },
    ".cm-content": { padding: "14px" },
    ".cm-gutters": { backgroundColor: "transparent", color: `color-mix(in srgb, ${muted} 55%, transparent)`, border: "none" },
    ".cm-activeLine": { backgroundColor: accentDim, opacity: 0.15 },
    ".cm-activeLineGutter": { backgroundColor: "transparent" },
    ".cm-cursor": { borderLeftColor: accent },
    ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": { backgroundColor: `${accentDim} !important` },
    "&.cm-focused": { outline: "none" },
    ".cm-line": { caretColor: accent },
  });
};

export default function Editor(props: Props) {
  let host!: HTMLDivElement;
  let view: EditorView | undefined;
  const themeCompartment = new Compartment();

  onMount(() => {
    const state = EditorState.create({
      doc: props.value,
      extensions: [
        javascript({ typescript: true }),
        lineNumbers(),
        highlightActiveLineGutter(),
        history(),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        syntaxHighlighting(lightHighlightStyle),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            props.onChange(update.state.doc.toString());
          }
        }),
        themeCompartment.of(buildTheme(host)),
      ],
    });
    view = new EditorView({ state, parent: host });

    const observer = new MutationObserver(() => {
      view?.dispatch({ effects: themeCompartment.reconfigure(buildTheme(host)) });
    });
    observer.observe(document.documentElement, { attributeFilter: ["data-theme"] });

    onCleanup(() => {
      observer.disconnect();
      view?.destroy();
    });
  });

  return <div class="h-full min-h-0 overflow-hidden" ref={host} />;
}
