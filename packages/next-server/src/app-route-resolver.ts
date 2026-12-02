/*
 * Adapted from almostnode's App Router route resolution
 * (src/frameworks/next-route-resolver.ts), Copyright (c) 2026 almostnode
 * contributors. MIT license; see THIRD_PARTY_LICENSES/almostnode-MIT.txt.
 */
import type { VfsBus } from "@bolojs/fs";

const PAGE_EXTENSIONS = [".tsx", ".jsx", ".ts", ".js"] as const;

export interface AppRoute {
  readonly page: string;
  readonly layouts: readonly string[];
  readonly params: Record<string, string | string[]>;
  readonly loading?: string;
  readonly error?: string;
  readonly notFound?: string;
}

interface DirEnt {
  readonly name: string;
  isDirectory(): boolean;
  isFile(): boolean;
}

const entriesOf = async (vfs: VfsBus, path: string): Promise<string[]> => {
  try {
    const entries = await vfs.readdir(path, { withFileTypes: true });
    return (entries as Array<string | DirEnt>).map((entry) =>
      typeof entry === "string" ? entry : entry.name,
    );
  } catch {
    return [];
  }
};

const isDirectory = async (vfs: VfsBus, path: string): Promise<boolean> => {
  try {
    const entries = await vfs.readdir(path);
    return Array.isArray(entries);
  } catch {
    return false;
  }
};

const findFile = async (vfs: VfsBus, dir: string, name: string): Promise<string | null> => {
  for (const ext of PAGE_EXTENSIONS) {
    const filePath = `${dir}/${name}${ext}`;
    if (await vfs.exists(filePath)) return filePath;
  }
  return null;
};

const findNearestFile = async (
  vfs: VfsBus,
  appDir: string,
  dir: string,
  name: string,
): Promise<string | undefined> => {
  let current = dir;
  while (current.startsWith(appDir)) {
    const found = await findFile(vfs, current, name);
    if (found) return found;
    const parent = current.replace(/\/[^/]+$/, "");
    if (parent === current) break;
    current = parent;
  }
  return undefined;
};

const routeGroups = async (vfs: VfsBus, dir: string): Promise<string[]> => {
  const groups: string[] = [];
  for (const entry of await entriesOf(vfs, dir)) {
    if (/^\([^)]+\)$/.test(entry) && (await isDirectory(vfs, `${dir}/${entry}`)))
      groups.push(entry);
  }
  return groups;
};

const dynamicEntries = async (vfs: VfsBus, dir: string): Promise<string[]> => {
  const entries = await entriesOf(vfs, dir);
  const dynamics: string[] = [];
  for (const entry of entries) {
    const catchAll = entry.startsWith("[...") || entry.startsWith("[[...");
    if (!entry.startsWith("[") || !entry.endsWith("]") || (!catchAll && entry.includes(".")))
      continue;
    if (await isDirectory(vfs, `${dir}/${entry}`)) dynamics.push(entry);
  }
  const rank = (entry: string) =>
    entry.startsWith("[[...") ? 2 : entry.startsWith("[...") ? 1 : 0;
  return dynamics.sort((a, b) => rank(a) - rank(b));
};

const withParam = (
  params: Record<string, string | string[]>,
  segment: string,
  current: string,
  rest: readonly string[],
): Record<string, string | string[]> => {
  if (segment.startsWith("[[...")) return { ...params, [segment.slice(5, -2)]: [current, ...rest] };
  if (segment.startsWith("[...")) return { ...params, [segment.slice(4, -1)]: [current, ...rest] };
  return { ...params, [segment.slice(1, -1)]: current };
};

/**
 * Resolve an App Router page route. Supports static segments, dynamic
 * segments, catch-all segments, route groups, and nested layouts. Async
 * server components, parallel routes, intercepting routes, metadata, and
 * streaming are intentionally outside this adapter's current compatibility
 * lane.
 */
export const resolveAppRoute = async (
  vfs: VfsBus,
  root: string,
  pathname: string,
): Promise<AppRoute | null> => {
  const appDir = `${root}/app`;
  if (!(await isDirectory(vfs, appDir))) return null;
  const segments = pathname === "/" ? [] : pathname.split("/").filter(Boolean);

  const finish = async (
    dir: string,
    layouts: readonly string[],
    params: Record<string, string | string[]>,
  ): Promise<AppRoute | null> => {
    const page = await findFile(vfs, dir, "page");
    if (!page) return null;
    return {
      page,
      layouts,
      params,
      loading: await findNearestFile(vfs, appDir, dir, "loading"),
      error: await findNearestFile(vfs, appDir, dir, "error"),
      notFound: await findNearestFile(vfs, appDir, dir, "not-found"),
    };
  };

  const tryPath = async (
    dir: string,
    remaining: readonly string[],
    layouts: readonly string[],
    params: Record<string, string | string[]>,
  ): Promise<AppRoute | null> => {
    const layout = await findFile(vfs, dir, "layout");
    const nestedLayouts = layout && !layouts.includes(layout) ? [...layouts, layout] : layouts;

    if (remaining.length === 0) {
      const direct = await finish(dir, nestedLayouts, params);
      if (direct) return direct;
      for (const group of await routeGroups(vfs, dir)) {
        const groupDir = `${dir}/${group}`;
        const groupLayout = await findFile(vfs, groupDir, "layout");
        const result = await finish(
          groupDir,
          groupLayout && !nestedLayouts.includes(groupLayout)
            ? [...nestedLayouts, groupLayout]
            : nestedLayouts,
          params,
        );
        if (result) return result;
      }
      for (const dynamic of await dynamicEntries(vfs, dir)) {
        if (!dynamic.startsWith("[[...")) continue;
        const result = await finish(`${dir}/${dynamic}`, nestedLayouts, params);
        if (result) return result;
      }
      return null;
    }

    const [current, ...rest] = remaining;
    const exact = `${dir}/${current}`;
    if (await isDirectory(vfs, exact)) {
      const result = await tryPath(exact, rest, nestedLayouts, params);
      if (result) return result;
    }

    for (const group of await routeGroups(vfs, dir)) {
      const groupDir = `${dir}/${group}`;
      const groupLayout = await findFile(vfs, groupDir, "layout");
      const groupLayouts =
        groupLayout && !nestedLayouts.includes(groupLayout)
          ? [...nestedLayouts, groupLayout]
          : nestedLayouts;
      const groupExact = `${groupDir}/${current}`;
      if (await isDirectory(vfs, groupExact)) {
        const result = await tryPath(groupExact, rest, groupLayouts, params);
        if (result) return result;
      }
      for (const dynamic of await dynamicEntries(vfs, groupDir)) {
        const consumed = dynamic.startsWith("[...") ? [] : rest;
        const result = await tryPath(
          `${groupDir}/${dynamic}`,
          consumed,
          groupLayouts,
          withParam(params, dynamic, current, rest),
        );
        if (result) return result;
      }
    }

    for (const dynamic of await dynamicEntries(vfs, dir)) {
      const consumed = dynamic.startsWith("[...") ? [] : rest;
      const result = await tryPath(
        `${dir}/${dynamic}`,
        consumed,
        nestedLayouts,
        withParam(params, dynamic, current, rest),
      );
      if (result) return result;
    }
    return null;
  };

  const rootLayout = await findFile(vfs, appDir, "layout");
  return tryPath(appDir, segments, rootLayout ? [rootLayout] : [], {});
};

export interface AppRouteHandlerMatch {
  readonly filePath: string;
  readonly params: Record<string, string | string[]>;
}

/** Resolve an App Router `route.ts`/`route.js` handler with the same static,
 * dynamic, catch-all, and route-group semantics as page routes. */
export const resolveAppRouteHandler = async (
  vfs: VfsBus,
  root: string,
  pathname: string,
): Promise<AppRouteHandlerMatch | null> => {
  const appDir = `${root}/app`;
  if (!(await isDirectory(vfs, appDir))) return null;
  const segments = pathname === "/" ? [] : pathname.split("/").filter(Boolean);

  const tryPath = async (
    dir: string,
    remaining: readonly string[],
    params: Record<string, string | string[]>,
  ): Promise<AppRouteHandlerMatch | null> => {
    if (remaining.length === 0) {
      const direct = await findFile(vfs, dir, "route");
      if (direct) return { filePath: direct, params };
      for (const group of await routeGroups(vfs, dir)) {
        const grouped = await findFile(vfs, `${dir}/${group}`, "route");
        if (grouped) return { filePath: grouped, params };
      }
      for (const dynamic of await dynamicEntries(vfs, dir)) {
        if (!dynamic.startsWith("[[...")) continue;
        const optional = await findFile(vfs, `${dir}/${dynamic}`, "route");
        if (optional) return { filePath: optional, params };
      }
      return null;
    }

    const [current, ...rest] = remaining;
    const exact = `${dir}/${current}`;
    if (await isDirectory(vfs, exact)) {
      const result = await tryPath(exact, rest, params);
      if (result) return result;
    }

    for (const group of await routeGroups(vfs, dir)) {
      const groupDir = `${dir}/${group}`;
      const groupExact = `${groupDir}/${current}`;
      if (await isDirectory(vfs, groupExact)) {
        const result = await tryPath(groupExact, rest, params);
        if (result) return result;
      }
      for (const dynamic of await dynamicEntries(vfs, groupDir)) {
        const consumed = dynamic.startsWith("[...") ? [] : rest;
        const result = await tryPath(
          `${groupDir}/${dynamic}`,
          consumed,
          withParam(params, dynamic, current, rest),
        );
        if (result) return result;
      }
    }

    for (const dynamic of await dynamicEntries(vfs, dir)) {
      const consumed = dynamic.startsWith("[...") ? [] : rest;
      const result = await tryPath(
        `${dir}/${dynamic}`,
        consumed,
        withParam(params, dynamic, current, rest),
      );
      if (result) return result;
    }
    return null;
  };

  return tryPath(appDir, segments, {});
};
