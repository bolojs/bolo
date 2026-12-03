// unplugin-icons setup shared by every apps/site app.
//
// `~icons/<set>/<name>` resolves to a React component. The built-in `jsx`
// compiler emits JSX source and needs svgr; this compiler emits plain
// `createElement` code instead, so the virtual modules need no JSX
// transform (the landing app runs both the React and Solid JSX plugins).
//
// Sets: `lucide` for UI glyphs, `logos` for full-color product marks.
// `unplugin-icons/vite` is passed in by each app's astro.config so it resolves
// from that app's own dependencies (this file lives outside the app roots).

const camel = (name) =>
  name.startsWith("aria-") || name.startsWith("data-")
    ? name
    : name.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

/** @type {import('unplugin-icons').CustomCompiler} */
const reactCreateElement = {
  compiler: (svg) => {
    const match = /^<svg([^>]*)>([\s\S]*)<\/svg>\s*$/.exec(svg.trim());
    if (!match) throw new Error("unplugin-icons: unexpected svg markup");
    const [, rawAttrs, inner] = match;
    const attrs = {};
    for (const [, key, value] of rawAttrs.matchAll(/([\w:-]+)="([^"]*)"/g)) {
      if (key === "xmlns:xlink") continue;
      attrs[key === "class" ? "className" : camel(key)] = value;
    }
    return [
      'import { createElement, forwardRef } from "react";',
      `const attrs = ${JSON.stringify({ ...attrs, "aria-hidden": "true", focusable: "false" })};`,
      `const html = { __html: ${JSON.stringify(inner)} };`,
      "const Icon = forwardRef((props, ref) => createElement('svg', { ...attrs, ...props, ref, dangerouslySetInnerHTML: html }));",
      "export default Icon;",
    ].join("\n");
  },
};

export const siteIcons = (Icons) =>
  Icons({ compiler: reactCreateElement, scale: 1, defaultClass: "icon", autoInstall: false });
