import { useEffect, useMemo, useRef, useState } from "react";
import LazyTreeView, {
  type BranchProps,
  type BaseNodeProps,
  type LazyTreeViewHandle,
} from "lazy-tree-view";
import "lazy-tree-view/styles.css";
import {
  Braces,
  ChevronRight,
  File,
  FileCode,
  FileJson,
  FileText,
  Folder,
  FolderOpen,
  Pencil,
  Plus,
  Search,
  Trash2,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";
import { buildFileTree } from "@/lib/tree";

interface Props {
  files: string[];
  activePath: string | null;
  /** Paths with unsaved editor changes; rendered with a dirty dot. */
  dirtyPaths?: string[];
  onSelect(path: string): void;
  /** Create a file/directory relative to the project root. */
  onCreate?(name: string, kind: "file" | "directory"): void;
  /** Rename a file relative to the project root. */
  onRename?(oldPath: string, newPath: string): void;
  /** Delete a file/directory relative to the project root. */
  onDelete?(path: string): void;
}

const EXT_ICON: Record<string, { icon: typeof File; className: string }> = {
  ts: { icon: FileCode, className: "text-blue-500" },
  tsx: { icon: FileCode, className: "text-blue-500" },
  js: { icon: FileCode, className: "text-yellow-500" },
  jsx: { icon: FileCode, className: "text-yellow-500" },
  json: { icon: FileJson, className: "text-amber-500" },
  css: { icon: Braces, className: "text-sky-500" },
  html: { icon: FileCode, className: "text-orange-500" },
  md: { icon: FileText, className: "text-muted-foreground" },
};

function fileIcon(name: string) {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  return EXT_ICON[ext] ?? { icon: File, className: "text-muted-foreground" };
}

const INDENT_PX = 14;

function Branch({ name, depth, isOpen, onToggleOpen }: BranchProps) {
  return (
    <div
      className="flex items-center gap-1.5 rounded-sm px-1.5 py-1 text-[13px] hover:bg-accent"
      style={{ paddingLeft: 6 + depth * INDENT_PX }}
      onClick={onToggleOpen}
      role="button"
      tabIndex={-1}
    >
      <ChevronRight
        className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", isOpen && "rotate-90")}
        aria-hidden="true"
      />
      {isOpen ? (
        <FolderOpen className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      ) : (
        <Folder className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      )}
      <span className="truncate">{name}</span>
    </div>
  );
}

function makeItemRenderer(
  activePath: string | null,
  onSelect: (path: string) => void,
  onRename?: (oldPath: string, newPath: string) => void,
  onDelete?: (path: string) => void,
  dirtyPaths?: string[],
) {
  return function Item({ id, name, depth }: BaseNodeProps) {
    const { icon: Icon, className } = fileIcon(name);
    const active = id === activePath;
    const [renaming, setRenaming] = useState(false);
    const [draft, setDraft] = useState(name);
    const commitRename = () => {
      setRenaming(false);
      const next = draft.trim();
      if (!next || next === name) return;
      onRename?.(id, next);
    };
    return (
      <div
        className={cn(
          "group flex items-center gap-1.5 rounded-sm px-1.5 py-1 text-[13px]",
          active ? "bg-accent text-accent-foreground" : "hover:bg-accent",
        )}
        style={{ paddingLeft: 6 + (depth + 1) * INDENT_PX }}
        onClick={() => !renaming && onSelect(id)}
        role="button"
        tabIndex={-1}
      >
        <Icon className={cn("size-3.5 shrink-0", className)} aria-hidden="true" />
        {renaming ? (
          <input
            autoFocus
            data-rename-input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commitRename}
            onKeyDown={(e) => {
              if (e.key === "Enter") commitRename();
              if (e.key === "Escape") {
                setDraft(name);
                setRenaming(false);
              }
            }}
            onClick={(e) => e.stopPropagation()}
            className="min-w-0 flex-1 rounded border border-border bg-transparent px-1 font-mono text-[12px] outline-none"
          />
        ) : (
          <span className="truncate font-mono text-[12px]">{name}</span>
        )}
        {!renaming && dirtyPaths?.includes(id) && (
          <span data-dirty title="Unsaved changes" className="size-1.5 shrink-0 rounded-full bg-primary" />
        )}
        <span className="ml-auto flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
          <button
            type="button"
            aria-label={`Rename ${name}`}
            title="Rename"
            data-rename
            className="rounded p-0.5 hover:bg-background/60"
            onClick={(e) => {
              e.stopPropagation();
              setDraft(name);
              setRenaming(true);
            }}
          >
            <Pencil className="size-3" aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label={`Delete ${name}`}
            title="Delete"
            data-delete
            className="rounded p-0.5 hover:bg-background/60"
            onClick={(e) => {
              e.stopPropagation();
              onDelete?.(id);
            }}
          >
            <Trash2 className="size-3" aria-hidden="true" />
          </button>
        </span>
      </div>
    );
  };
}

export default function FileTree({
  files,
  activePath,
  dirtyPaths,
  onSelect,
  onCreate,
  onRename,
  onDelete,
}: Props) {
  const treeRef = useRef<LazyTreeViewHandle>(null);
  const [filter, setFilter] = useState("");
  const [creating, setCreating] = useState(false);
  const [createName, setCreateName] = useState("");

  const filtered = useMemo(() => {
    if (!filter.trim()) return files;
    const q = filter.trim().toLowerCase();
    return files.filter((f) => f.toLowerCase().includes(q));
  }, [files, filter]);

  const tree = useMemo(() => buildFileTree(filtered), [filtered]);
  const Item = useMemo(
    () => makeItemRenderer(activePath, onSelect, onRename, onDelete, dirtyPaths),
    [activePath, onSelect, onRename, onDelete, dirtyPaths],
  );

  useEffect(() => {
    treeRef.current?.setTree(tree);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tree]);

  return (
    <div className="flex h-full min-h-0 flex-col border-r border-border">
      <div className="flex shrink-0 items-center gap-1 border-b border-border px-1.5 py-1">
        <span className="min-w-0 flex-1 truncate text-[10.5px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">
          Files
        </span>
        <button
          type="button"
          data-new-file
          aria-label="New file"
          title="New file"
          className="rounded p-0.5 text-muted-foreground hover:text-foreground"
          onClick={() => {
            setCreateName("");
            setCreating(true);
          }}
        >
          <Plus className="size-3.5" aria-hidden="true" />
        </button>
      </div>
      {creating && (
        <div className="shrink-0 border-b border-border p-1.5">
          <Input
            autoFocus
            data-create-input
            value={createName}
            onChange={(e) => setCreateName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                const name = createName.trim();
                setCreating(false);
                if (name) onCreate?.(name, "file");
              }
              if (e.key === "Escape") setCreating(false);
            }}
            placeholder="new-file.tsx"
            className="h-7 text-xs"
          />
        </div>
      )}
      <div className="relative shrink-0 border-b border-border p-1.5">
        <Search className="pointer-events-none absolute left-4 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Filter files…"
          className="h-7 pl-7 text-xs"
        />
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <div className="p-1">
          <LazyTreeView
            ref={treeRef}
            initialTree={tree}
            loadChildren={async () => []}
            allowDragAndDrop={false}
            branch={Branch}
            item={Item}
          />
        </div>
      </ScrollArea>
    </div>
  );
}
