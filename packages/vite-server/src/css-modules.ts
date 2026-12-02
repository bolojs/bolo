/*
 * CSS Modules implementation adapted from almostnode's framework transforms,
 * Copyright (c) 2026 almostnode contributors. MIT license: permission is hereby
 * granted, free of charge, to any person obtaining a copy of this software and
 * associated documentation files (the "Software"), to deal in the Software
 * without restriction, including without limitation the rights to use, copy,
 * modify, merge, publish, distribute, sublicense, and/or sell copies of the
 * Software, subject to inclusion of this copyright and permission notice.
 */
import * as csstree from "css-tree";

const simpleHash = (input: string): string => {
  let hash = 5381;
  for (let i = 0; i < input.length; i++) {
    hash = ((hash << 5) + hash + input.charCodeAt(i)) >>> 0;
  }
  return hash.toString(36);
};

const styleInjection = (
  css: string,
  filePath: string,
): string => `const css = ${JSON.stringify(css)};
const styleId = ${JSON.stringify(filePath)};
let style = document.querySelector('style[data-vite-dev-id="' + styleId + '"]');
if (!style) {
  style = document.createElement('style');
  style.setAttribute('data-vite-dev-id', styleId);
  document.head.appendChild(style);
}
style.textContent = css;
`;

/** Serve plain CSS as a JS module that creates or updates its style tag. */
export const plainCssModule = (
  css: string,
  filePath: string,
): string => `${styleInjection(css, filePath)}
export default css;
`;

/** Scope class selectors and export the CSS Module class-name mapping. */
export const cssModuleModule = (css: string, filePath: string): string => {
  try {
    const fileHash = simpleHash(`${filePath}\n${css}`).slice(0, 6);
    const classMap: Record<string, string> = {};
    const ast = csstree.parse(css);

    csstree.walk(ast, {
      visit: "ClassSelector",
      enter(node: csstree.ClassSelector) {
        if (!classMap[node.name]) classMap[node.name] = `${node.name}_${fileHash}`;
      },
    });
    csstree.walk(ast, {
      visit: "ClassSelector",
      enter(node: csstree.ClassSelector) {
        if (classMap[node.name]) node.name = classMap[node.name];
      },
    });

    const scopedCss = csstree.generate(ast);
    const entries = Object.entries(classMap)
      .map(([key, value]) => `  ${JSON.stringify(key)}: ${JSON.stringify(value)}`)
      .join(",\n");
    return `${styleInjection(scopedCss, filePath)}
const classes = {
${entries}
};
export default classes;
`;
  } catch {
    return plainCssModule(css, filePath);
  }
};
