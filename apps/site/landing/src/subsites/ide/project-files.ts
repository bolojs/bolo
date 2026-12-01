import type { VfsBus } from "@bolojs/fs";

const IGNORED = new Set(["node_modules", ".npm-cache", ".git"]);

export const listProjectFiles = async (vfs: VfsBus, root: string): Promise<string[]> => {
  const files: string[] = [];
  const walk = async (dir: string) => {
    let entries;
    try {
      entries = await vfs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries as { name: string; isDirectory(): boolean }[]) {
      if (IGNORED.has(entry.name)) continue;
      const path = `${dir.replace(/\/$/, "")}/${entry.name}`;
      if (entry.isDirectory()) await walk(path);
      else files.push(path);
    }
  };
  await walk(root);
  return files.sort();
};

export interface ContentSearchResult {
  path: string;
  line: number;
  text: string;
}

export const searchProjectFiles = async (
  vfs: VfsBus,
  files: string[],
  query: string,
  limit = 80,
): Promise<ContentSearchResult[]> => {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const results: ContentSearchResult[] = [];
  for (const path of files) {
    if (results.length >= limit) break;
    if (/\.(png|jpe?g|gif|webp|ico|lock)$/i.test(path)) continue;
    let contents = "";
    try {
      const data = await vfs.readFile(path);
      contents = typeof data === "string" ? data : new TextDecoder().decode(data);
    } catch {
      continue;
    }
    const lines = contents.split(/\r?\n/);
    for (let index = 0; index < lines.length; index += 1) {
      const text = lines[index] ?? "";
      if (text.toLowerCase().includes(needle)) {
        results.push({ path, line: index + 1, text: text.trim().slice(0, 180) });
        if (results.length >= limit) break;
      }
    }
  }
  return results;
};
