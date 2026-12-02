/*
 * Adapted from almostnode's framework transforms (src/frameworks/code-transforms.ts
 * and src/frameworks/vite-dev-server.ts), Copyright (c) 2026 almostnode contributors.
 * MIT license: permission is hereby granted, free of charge, to any person obtaining
 * a copy of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights to use,
 * copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the
 * Software, subject to inclusion of this copyright and permission notice.
 */
import * as acorn from "acorn";

const isUppercaseStart = (name: string): boolean =>
  name.length > 0 && name[0] >= "A" && name[0] <= "Z";

const detectReactComponentsAst = (code: string): string[] => {
  const ast = acorn.parse(code, { ecmaVersion: "latest", sourceType: "module" });
  const components: string[] = [];
  const add = (name: string) => {
    if (isUppercaseStart(name) && !components.includes(name)) components.push(name);
  };

  for (const node of (ast as acorn.Program & { body: any[] }).body) {
    if (node.type === "FunctionDeclaration" && node.id) add(node.id.name);
    if (
      node.type === "ExportDefaultDeclaration" &&
      node.declaration?.type === "FunctionDeclaration" &&
      node.declaration.id
    ) {
      add(node.declaration.id.name);
    }
    if (
      node.type === "ExportNamedDeclaration" &&
      node.declaration?.type === "FunctionDeclaration" &&
      node.declaration.id
    ) {
      add(node.declaration.id.name);
    }

    const variable =
      node.type === "VariableDeclaration"
        ? node
        : node.type === "ExportNamedDeclaration" && node.declaration?.type === "VariableDeclaration"
          ? node.declaration
          : null;
    if (!variable) continue;
    for (const declarator of variable.declarations) {
      if (!declarator.id?.name || !declarator.init) continue;
      if (
        declarator.init.type === "ArrowFunctionExpression" ||
        declarator.init.type === "FunctionExpression" ||
        declarator.init.type === "CallExpression"
      ) {
        add(declarator.id.name);
      }
    }
  }
  return components;
};

const detectReactComponentsRegex = (code: string): string[] => {
  const components: string[] = [];
  const add = (name: string) => {
    if (!components.includes(name)) components.push(name);
  };
  for (const match of code.matchAll(
    /(?:^|\n)(?:export\s+)?(?:async\s+)?function\s+([A-Z][\w]*)\s*\(/g,
  )) {
    add(match[1]);
  }
  for (const match of code.matchAll(
    /(?:^|\n)(?:export\s+)?(?:const|let|var)\s+([A-Z][\w]*)\s*=/g,
  )) {
    add(match[1]);
  }
  return components;
};

export const detectReactComponents = (code: string): string[] => {
  try {
    return detectReactComponentsAst(code);
  } catch {
    return detectReactComponentsRegex(code);
  }
};

interface ReactComponentSignatureTarget {
  readonly name: string;
  readonly insertBefore: number;
  readonly bodyStart: number;
}

const findSignatureTargets = (
  code: string,
  components: string[],
): ReactComponentSignatureTarget[] => {
  try {
    const ast = acorn.parse(code, { ecmaVersion: "latest", sourceType: "module" });
    const targets: ReactComponentSignatureTarget[] = [];
    const wanted = new Set(components);

    for (const node of (ast as acorn.Program & { body: any[] }).body) {
      let insertBefore = node.start;
      let declaration: any = null;

      if (node.type === "FunctionDeclaration") {
        declaration = node;
      } else if (
        node.type === "ExportDefaultDeclaration" &&
        node.declaration?.type === "FunctionDeclaration"
      ) {
        declaration = node.declaration;
      } else if (
        node.type === "ExportNamedDeclaration" &&
        node.declaration?.type === "FunctionDeclaration"
      ) {
        declaration = node.declaration;
      }

      if (
        declaration?.id?.name &&
        wanted.has(declaration.id.name) &&
        declaration.body?.type === "BlockStatement"
      ) {
        targets.push({
          name: declaration.id.name,
          insertBefore,
          bodyStart: declaration.body.start,
        });
        continue;
      }

      const variable =
        node.type === "VariableDeclaration"
          ? node
          : node.type === "ExportNamedDeclaration" &&
              node.declaration?.type === "VariableDeclaration"
            ? node.declaration
            : null;
      if (!variable) continue;
      for (const declarator of variable.declarations) {
        const name = declarator.id?.name;
        const init = declarator.init;
        if (
          name &&
          wanted.has(name) &&
          (init?.type === "ArrowFunctionExpression" || init?.type === "FunctionExpression") &&
          init.body?.type === "BlockStatement"
        ) {
          targets.push({ name, insertBefore, bodyStart: init.body.start });
        }
      }
    }
    return targets;
  } catch {
    return [];
  }
};

/** Register uppercase React component exports with the injected Refresh runtime. */
export const addReactRefresh = (code: string, filename: string): string => {
  const hotId = JSON.stringify(filename);
  const components = detectReactComponents(code);
  if (components.length === 0) {
    return `// HMR setup
import.meta.hot = window.__vite_hot_context__(${hotId});

${code}

if (import.meta.hot) {
  import.meta.hot.accept();
}
`;
  }

  const targets = findSignatureTargets(code, components);
  const insertions: { pos: number; text: string }[] = [];
  const signatureCalls: string[] = [];
  targets.forEach((target, index) => {
    const sig = `_refreshSig${index}`;
    insertions.push({
      pos: target.insertBefore,
      text: `const ${sig} = globalThis.$RefreshSig$ ? globalThis.$RefreshSig$() : (type) => type;\n`,
    });
    insertions.push({ pos: target.bodyStart + 1, text: `\n${sig}();` });
    signatureCalls.push(
      `  ${sig}(${target.name}, ${JSON.stringify(`${filename} ${target.name}`)});`,
    );
  });

  let signedCode = code;
  for (const insertion of insertions.sort((a, b) => b.pos - a.pos)) {
    signedCode = `${signedCode.slice(0, insertion.pos)}${insertion.text}${signedCode.slice(insertion.pos)}`;
  }

  const registrations = components
    .map((name) => `  $RefreshReg$(${name}, ${JSON.stringify(`${filename} ${name}`)});`)
    .join("\n");
  return `// HMR setup
import.meta.hot = window.__vite_hot_context__(${hotId});

${signedCode}

// React Refresh registration
if (import.meta.hot) {
${signatureCalls.join("\n")}
${registrations}
  import.meta.hot.accept(() => {
    if (window.$RefreshRuntime$) {
      window.$RefreshRuntime$.performReactRefresh();
    }
  });
}
`;
};

export const reactRefreshPreamble = (reactRefreshUrl: string): string => `<script type="module">
const RefreshRuntime = await import(${JSON.stringify(reactRefreshUrl)}).then((m) => m.default || m);
RefreshRuntime.injectIntoGlobalHook(window);
window.$RefreshRuntime$ = RefreshRuntime;
window.$RefreshReg$ = (type, id) => RefreshRuntime.register(type, id);
window.$RefreshSig$ = () => RefreshRuntime.createSignatureFunctionForTransform();
</script>`;

export const hmrClientScript = (channelName: string): string => `<script type="module">
(() => {
  const hotModules = new Map();
  const pendingUpdates = new Map();

  window.__vite_hot_context__ = (ownerPath) => {
    if (hotModules.has(ownerPath)) return hotModules.get(ownerPath);
    const hot = {
      data: {},
      accept(callback) { hot._acceptCallback = callback; },
      dispose(callback) { hot._disposeCallback = callback; },
      invalidate() { location.reload(); },
      prune(callback) { hot._pruneCallback = callback; },
      on() {}, off() {}, send() {},
      _acceptCallback: null,
      _disposeCallback: null,
      _pruneCallback: null,
    };
    hotModules.set(ownerPath, hot);
    return hot;
  };

  const channel = new BroadcastChannel(${JSON.stringify(channelName)});
  channel.addEventListener("message", (event) => {
    const update = event.data;
    if (!update || !update.path) return;
    if (update.type === "full-reload") {
      location.reload();
      return;
    }
    if (update.type !== "update") return;
    const path = update.path.startsWith("/") ? update.path : "/" + update.path;
    if (path.endsWith(".css")) {
      void updateCss(path, update.timestamp);
    } else if (/\\.(jsx?|tsx?)$/.test(path)) {
      void updateJs(path, update.timestamp);
    }
  });

  const updateCss = async (path, timestamp) => {
    const suffix = (path.includes("?") ? "&" : "?") + "import&t=" + timestamp;
    await import("." + path + suffix).catch((error) => {
      console.warn("[bolo:vite] CSS HMR update failed; reloading", error);
      location.reload();
    });
  };

  const updateJs = async (path, timestamp) => {
    const hot = hotModules.get(path);
    try {
      if (hot?._disposeCallback) hot._disposeCallback(hot.data);
      pendingUpdates.set(path, timestamp);
      if (pendingUpdates.size !== 1) return;
      setTimeout(async () => {
        try {
          for (const [modulePath, ts] of pendingUpdates) {
            await import("." + modulePath + "?t=" + ts);
          }
          if (window.$RefreshRuntime$) {
            window.$RefreshRuntime$.performReactRefresh();
            pendingUpdates.clear();
          } else {
            console.warn("[bolo:vite] React Refresh runtime unavailable; reloading");
            location.reload();
          }
        } catch (error) {
          pendingUpdates.clear();
          console.warn("[bolo:vite] JS HMR update failed; reloading", error);
          location.reload();
        }
      }, 30);
    } catch {
      location.reload();
    }
  };
})();
</script>`;
