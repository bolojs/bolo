import type { VfsBus } from "@bolojs/fs";

export interface PreviewHmrEvent {
  readonly type: "update" | "full-reload" | string;
  readonly path?: string;
}

/** Narrow contract implemented by optional framework preview adapters. */
export interface PreviewDevServer {
  /** `module` means the adapter can consume file-update events itself;
   * otherwise source changes are delivered as full-reload events. The adapter
   * owns client delivery for both modes through `broadcastHmr`. */
  readonly hmrMode?: "module" | "reload";
  start(): Promise<void> | void;
  stop(): Promise<void> | void;
  onFetch(url: string, request: Request): Promise<Response | null | undefined>;
  broadcastHmr?(event: PreviewHmrEvent): void;
}

export interface PreviewServerFactoryContext {
  readonly vfs: VfsBus;
  readonly root: string;
  /** Scope-relative mount path without a trailing slash, e.g. `/__preview`. */
  readonly base: string;
}

export type PreviewServerFactory = (
  context: PreviewServerFactoryContext,
) => PreviewDevServer | undefined;

export interface PreviewServerRegistration {
  readonly name?: string;
  /** Virtual port reported through `server-ready`. */
  readonly port: number;
  /** Mount path relative to the service-worker scope, without slashes at either end. */
  readonly path: string;
  /** Strip the mount prefix before handing the URL to the adapter. */
  readonly stripPrefix?: boolean;
  /** Allow host-page dynamic imports of adapter modules (used by Next data/API execution). */
  readonly cors?: boolean;
  /** Return true to suppress an HMR/reload event for a changed VFS path. */
  readonly ignoreHmr?: (path: string) => boolean;
  readonly create: PreviewServerFactory;
}
