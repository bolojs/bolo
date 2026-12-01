/** @jsxImportSource solid-js */
import { createEffect, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import type { JSX } from "solid-js";
import type { VfsBus } from "@bolojs/fs";
import { FileGlyphIcon, FolderGlyphIcon } from "../workbench/icons";

interface Props {
  vfs: VfsBus;
  /** Directory to show as the tree root, e.g. the container workdir. */
  root: string;
  activePath: string | null;
  /** Paths with unsaved editor changes; rendered with a dirty dot. */
  dirtyPaths?: string[];
  onSelect(path: string): void;
  onRename?(oldPath: string, newPath: string): void;
  onDelete?(path: string): void;
  onCreate?(parentDir: string, name: string, kind: "file" | "directory"): void;
  /** Extra paths to hide, matched by prefix. Defaults to hiding nothing. */
  exclude?: (path: string) => boolean;
}

interface Node {
  name: string;
  path: string;
  dir: boolean;
  children: Node[];
}

/**
 * File tree over a VfsBus directory: initial recursive read, then kept in
 * sync by the VFS watch stream. Directories expand/collapse locally.
 *
 * StackBlitz-parity interactions: click-to-open with dirty dots, per-node
 * rename/delete actions (inline on hover) and a create-file/directory
 * control on the root header — all wired through to the runtime fs by the
 * host subsite via the optional callbacks.
 */
export default function FileTree(props: Props) {
  const [tree, setTree] = createSignal<Node[]>([]);
  const [expanded, setExpanded] = createSignal<Set<string>>(new Set([props.root]));
  const [filter, setFilter] = createSignal("");
  const [creating, setCreating] = createSignal<"file" | "directory" | null>(null);
  const [createName, setCreateName] = createSignal("");
  const [renaming, setRenaming] = createSignal<string | null>(null);
  const [renameValue, setRenameValue] = createSignal("");
  const [error, setError] = createSignal<string | null>(null);

  const parentOf = (path: string) => {
    const idx = path.lastIndexOf("/");
    return idx > 0 ? path.slice(0, idx) : props.root;
  };

  const matchesFilter = (node: Node, q: string): boolean => {
    if (node.name.toLowerCase().includes(q)) return true;
    return node.children.some((child) => matchesFilter(child, q));
  };

  const readTree = async (dir: string): Promise<Node[]> => {
    const exclude = props.exclude;
    let entries;
    try {
      entries = await props.vfs.readdir(dir, { withFileTypes: true });
    } catch {
      return [];
    }
    const nodes: Node[] = [];
    for (const entry of entries as { name: string; isDirectory: () => boolean }[]) {
      const path = `${dir.replace(/\/$/, "")}/${entry.name}`;
      if (exclude?.(path)) continue;
      const isDir = entry.isDirectory();
      nodes.push({
        name: entry.name,
        path,
        dir: isDir,
        children: isDir ? await readTree(path) : [],
      });
    }
    return nodes.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
  };

  const refresh = async () => {
    setTree(await readTree(props.root));
  };

  onMount(() => {
    void refresh();
    const unwatch = props.vfs.watch("**", () => {
      void refresh();
    });
    onCleanup(() => unwatch.close());
  });

  createEffect(() => {
    const active = props.activePath;
    if (!active?.startsWith(props.root)) return;
    const parts = active.split("/").filter(Boolean);
    setExpanded((prev) => {
      const next = new Set(prev);
      for (let index = 1; index < parts.length; index += 1) {
        next.add(`/${parts.slice(0, index).join("/")}`);
      }
      return next;
    });
  });

  const toggle = (path: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const reportError = (err: unknown) => {
    setError(err instanceof Error ? err.message : String(err));
    setTimeout(() => setError(null), 4000);
  };

  const submitCreate = async () => {
    const kind = creating();
    const name = createName().trim();
    setCreating(null);
    setCreateName("");
    if (!kind || !name) return;
    const path = `${props.root.replace(/\/$/, "")}/${name}`;
    try {
      if (kind === "directory") {
        await props.vfs.mkdir(path, { recursive: true });
      } else {
        await props.vfs.writeFile(path, "");
      }
      if (kind === "directory") toggle(path);
      else props.onSelect(path);
      props.onCreate?.(props.root, name, kind);
    } catch (err) {
      reportError(err);
    }
  };

  const submitRename = async (node: Node) => {
    const value = renameValue().trim();
    setRenaming(null);
    setRenameValue("");
    if (!value || value === node.name) return;
    const newPath = `${parentOf(node.path)}/${value}`;
    try {
      await props.vfs.rename(node.path, newPath);
      props.onRename?.(node.path, newPath);
    } catch (err) {
      reportError(err);
    }
  };

  const remove = async (node: Node) => {
    try {
      await props.vfs.rm(node.path, { recursive: true });
      props.onDelete?.(node.path);
    } catch (err) {
      reportError(err);
    }
  };

  const actionBtn =
    "rounded px-1 text-[11px] leading-none text-muted opacity-0 transition-opacity hover:text-[var(--fg)] focus:opacity-100 group-hover/node:opacity-100";

  const renderNodes = (nodes: Node[], depth: number): JSX.Element => {
    const q = filter().trim().toLowerCase();
    const visible = q ? nodes.filter((node) => matchesFilter(node, q)) : nodes;
    return (
      <For each={visible}>
        {(node) => (
          <>
            <div
              class={`group/node flex w-full items-center gap-1 rounded text-left text-[12.5px] ${
                node.path === props.activePath
                  ? "bg-[color-mix(in_srgb,var(--fg)_8%,transparent)] text-[var(--fg)]"
                  : "text-muted hover:text-[var(--fg)]"
              }`}
              style={{ "padding-left": `${8 + depth * 14}px` }}
            >
              <button
                type="button"
                data-file={node.path}
                class="flex min-w-0 flex-1 items-center gap-1 rounded px-1.5 py-0.5"
                onClick={() => (node.dir ? toggle(node.path) : props.onSelect(node.path))}
              >
                <span class="w-3 shrink-0 text-[10px]">
                  {node.dir ? (expanded().has(node.path) ? "▾" : "▸") : ""}
                </span>
                {node.dir ? (
                  <FolderGlyphIcon class="size-3.5 shrink-0 opacity-75" />
                ) : (
                  <FileGlyphIcon class="size-3.5 shrink-0 opacity-65" />
                )}
                <Show
                  when={renaming() === node.path}
                  fallback={<span class="truncate">{node.name}</span>}
                >
                  <input
                    type="text"
                    data-rename-input
                    value={renameValue()}
                    class="min-w-0 flex-1 rounded border border-border bg-[var(--surface-2)] px-1 text-[12px] text-[var(--fg)] outline-none"
                    onInput={(e) => setRenameValue(e.currentTarget.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void submitRename(node);
                      if (e.key === "Escape") setRenaming(null);
                    }}
                    onBlur={() => void submitRename(node)}
                    ref={(el) => setTimeout(() => el.focus(), 0)}
                  />
                </Show>
                <Show when={props.dirtyPaths?.includes(node.path)}>
                  <span
                    data-dirty
                    title="Unsaved changes"
                    class="size-1.5 shrink-0 rounded-full bg-[var(--accent)]"
                  />
                </Show>
              </button>
              <span class="flex shrink-0 items-center gap-0.5 pr-1">
                <button
                  type="button"
                  aria-label={`Rename ${node.name}`}
                  title="Rename"
                  class={actionBtn}
                  onClick={() => {
                    setRenaming(node.path);
                    setRenameValue(node.name);
                  }}
                >
                  ✎
                </button>
                <button
                  type="button"
                  aria-label={`Delete ${node.name}`}
                  title="Delete"
                  class={actionBtn}
                  onClick={() => void remove(node)}
                >
                  ×
                </button>
              </span>
            </div>
            {node.dir && expanded().has(node.path) && renderNodes(node.children, depth + 1)}
          </>
        )}
      </For>
    );
  };

  return (
    <div data-panel="file-tree" class="flex h-full min-h-0 flex-col overflow-hidden">
      <div class="flex shrink-0 items-center gap-1 border-b border-border px-2 py-1.5">
        <span class="min-w-0 flex-1 truncate text-[11px] text-muted">project</span>
        <button
          type="button"
          data-new-file
          aria-label="New file"
          title="New file"
          class="rounded px-1 text-[12px] text-muted hover:text-[var(--fg)]"
          onClick={() => {
            setCreating("file");
            setCreateName("");
          }}
        >
          ＋
        </button>
        <button
          type="button"
          data-new-dir
          aria-label="New folder"
          title="New folder"
          class="rounded px-1 text-[12px] text-muted hover:text-[var(--fg)]"
          onClick={() => {
            setCreating("directory");
            setCreateName("");
          }}
        >
          ▤+
        </button>
      </div>
      <div class="shrink-0 px-2 pb-1">
        <input
          type="text"
          data-file-filter
          value={filter()}
          placeholder="Filter files…"
          aria-label="Filter files"
          class="w-full rounded border border-border bg-[var(--surface-2)] px-1.5 py-0.5 text-[12px] text-[var(--fg)] outline-none placeholder:text-muted"
          onInput={(e) => setFilter(e.currentTarget.value)}
        />
      </div>
      <Show when={creating()}>
        {(kind) => (
          <div class="shrink-0 px-2 pb-1" style={{ "padding-left": "8px" }}>
            <input
              type="text"
              data-create-input
              value={createName()}
              placeholder={kind() === "file" ? "new-file.ts" : "new-folder"}
              aria-label={`New ${kind()} name`}
              class="w-full rounded border border-border bg-[var(--surface-2)] px-1.5 py-0.5 text-[12px] text-[var(--fg)] outline-none placeholder:text-muted"
              onInput={(e) => setCreateName(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void submitCreate();
                if (e.key === "Escape") setCreating(null);
              }}
              onBlur={() => void submitCreate()}
              ref={(el) => setTimeout(() => el.focus(), 0)}
            />
          </div>
        )}
      </Show>
      <Show when={error()}>
        <p
          role="alert"
          data-tree-error
          class="shrink-0 px-2 py-1 text-[11.5px] text-[var(--danger)]"
        >
          {error()}
        </p>
      </Show>
      <nav aria-label="File tree" class="h-full min-h-0 flex-1 overflow-auto py-1">
        {renderNodes(tree(), 0)}
      </nav>
    </div>
  );
}
