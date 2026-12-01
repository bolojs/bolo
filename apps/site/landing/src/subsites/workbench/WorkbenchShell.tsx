/** @jsxImportSource solid-js */
import {
  createRenderEffect,
  createSignal,
  For,
  getOwner,
  onCleanup,
  onMount,
  runWithOwner,
  Show,
} from "solid-js";
import type { JSX } from "solid-js";
import SplitPane from "../ui/SplitPane";
import ActivityRail from "./ActivityRail";
import TabStrip from "./TabStrip";
import BottomPanel from "./BottomPanel";
import StatusBar from "./StatusBar";
import { BottomPanelIcon, RightPanelIcon, SidebarIcon } from "./icons";
import type { WorkbenchContext, WorkbenchShellProps } from "./types";

const IDE_VARS = [
  "--surface:#1e1e1e",
  "--surface-2:#252526",
  "--fg:#cccccc",
  "--muted:#8b8b8b",
  "--border:#3c3c3c",
  "--accent:#007fd4",
  "--accent-dim:rgba(0,127,212,0.2)",
  "--success:#4ec9b0",
  "--danger:#f14c4c",
  "color-scheme:dark",
].join(";");

/**
 * VSCode/Paseo-style workbench shell: titlebar + activity rail + contextual
 * sidebar | tabbed editor over a bottom panel | optional browser pane, over a
 * status bar. The shell owns chrome only — runtime state stays in each
 * subsite and is injected through the view/tab/status render closures.
 *
 * Region elements are built lazily-once so their DOM (xterm, CodeMirror,
 * iframes) survives collapse/expand reparenting and is never created while
 * `placeholder` is shown.
 */
export default function WorkbenchShell(props: WorkbenchShellProps) {
  const sidebarViews = () => props.sidebar ?? [];
  const bottomPanels = () => props.bottom ?? [];
  const [viewId, setViewId] = createSignal<string | null>(null);
  const [sidebarVisible, setSidebarVisible] = createSignal(props.sidebarInitiallyVisible !== false);
  const [panelId, setPanelId] = createSignal<string | null>(null);
  const [panelVisible, setPanelVisible] = createSignal(true);
  const [rightVisible, setRightVisible] = createSignal(true);
  let rootEl!: HTMLDivElement;

  const ide = () => props.chrome === "ide";
  const activeViewId = () => viewId() ?? sidebarViews()[0]?.id ?? null;
  const activeView = () => sidebarViews().find((view) => view.id === activeViewId());
  const activePanelId = () => panelId() ?? bottomPanels()[0]?.id ?? null;
  const showSidebar = () => sidebarViews().length > 0 && sidebarVisible();
  const showRail = () => sidebarViews().length > 1 || (ide() && sidebarViews().length > 0);
  const showRight = () => props.right != null && rightVisible();

  const ctx: WorkbenchContext = {
    sidebarVisible,
    toggleSidebar: () => setSidebarVisible((v) => !v),
    panelVisible,
    togglePanel: () => setPanelVisible((v) => !v),
    rightVisible,
    toggleRight: () => setRightVisible((v) => !v),
  };

  const selectView = (id: string) => {
    if (activeViewId() === id) {
      setSidebarVisible((v) => !v);
    } else {
      setViewId(id);
      setSidebarVisible(true);
    }
  };

  const tabList = () => props.tabs?.tabs() ?? [];
  const activeTabId = () => props.tabs?.activeId() ?? null;
  const closeTab = (id: string) => {
    tabList()
      .find((tab) => tab.id === id)
      ?.onClose?.();
    props.tabs?.close(id);
  };

  const owner = getOwner();
  const once = (build: () => JSX.Element): (() => JSX.Element) => {
    let el: JSX.Element | undefined;
    return () => (el ??= runWithOwner(owner, build));
  };

  const sidebar = once(() => (
    <div class="flex h-full min-h-0 w-full flex-col overflow-hidden bg-[var(--surface)]">
      <For each={sidebarViews()}>
        {(view) => (
          <div
            classList={{
              hidden: view.id !== activeViewId(),
              "flex h-full min-h-0 flex-1 flex-col": view.id === activeViewId(),
            }}
          >
            <div class="flex h-9 shrink-0 items-center justify-between px-4 text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">
              <span>{view.title}</span>
            </div>
            <div class="min-h-0 flex-1 overflow-hidden">{view.render()}</div>
          </div>
        )}
      </For>
    </div>
  ));

  const main = once(() => (
    <div
      data-panel="main"
      class="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-[var(--surface-2)]"
    >
      {props.tabs ? (
        <>
          <TabStrip
            tabs={tabList()}
            activeId={activeTabId()}
            onActivate={(id) => props.tabs?.activate(id)}
            onClose={closeTab}
          />
          <Show when={activeTabId()?.startsWith("code:")}>
            <div
              data-panel="breadcrumbs"
              class="flex h-7 shrink-0 items-center gap-1 border-b border-border bg-[var(--surface-2)] px-3 text-[11.5px] text-muted"
            >
              {(activeTabId() ?? "")
                .slice("code:".length)
                .split("/")
                .filter(Boolean)
                .map((part, index, parts) => (
                  <>
                    <span classList={{ "text-[var(--fg)]": index === parts.length - 1 }}>
                      {part}
                    </span>
                    <Show when={index < parts.length - 1}>
                      <span class="opacity-60">›</span>
                    </Show>
                  </>
                ))}
            </div>
          </Show>
          <div class="relative min-h-0 flex-1 overflow-hidden">
            <For each={tabList()}>
              {(tab) => (
                <div
                  data-active-tab={tab.id === activeTabId() ? tab.id : undefined}
                  classList={{
                    hidden: tab.id !== activeTabId(),
                    "h-full w-full": tab.id === activeTabId(),
                  }}
                >
                  {tab.render()}
                </div>
              )}
            </For>
            <Show when={tabList().length === 0}>
              <div class="flex h-full items-center justify-center text-[12.5px] text-muted">
                Open a file from the explorer
              </div>
            </Show>
          </div>
        </>
      ) : (
        (props.children ?? null)
      )}
    </div>
  ));

  const bottom = once(() => (
    <BottomPanel
      panels={bottomPanels()}
      activeId={activePanelId()}
      onSelect={setPanelId}
      onCollapse={() => setPanelVisible(false)}
    />
  ));

  const editorColumn = once(() => (
    <div class="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {bottomPanels().length > 0 && panelVisible() ? (
        <SplitPane
          direction="column"
          initialRatio={0.68}
          min={0.35}
          max={0.82}
          dataPanel="workbench-main"
          first={main()}
          second={bottom()}
        />
      ) : (
        <div class="flex min-h-0 flex-1 flex-col overflow-hidden">{main()}</div>
      )}
    </div>
  ));

  const right = once(() => (
    <div
      data-panel="right"
      class="flex h-full min-h-0 w-full flex-col overflow-hidden border-l border-border bg-[var(--surface)]"
    >
      {props.right?.render()}
    </div>
  ));

  const center = once(() => (
    <div class="flex h-full min-h-0 min-w-0 flex-1 overflow-hidden">
      {showRight() ? (
        <SplitPane
          direction="row"
          initialRatio={0.62}
          min={0.38}
          max={0.78}
          dataPanel="editor-preview"
          first={editorColumn()}
          second={right()}
        />
      ) : (
        editorColumn()
      )}
    </div>
  ));

  const layoutButton = (
    label: string,
    pressed: boolean,
    onClick: () => void,
    icon: JSX.Element,
  ) => (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      class={`flex size-7 items-center justify-center rounded transition-colors ${
        pressed
          ? "text-[var(--fg)]"
          : "text-muted hover:bg-[color-mix(in_srgb,var(--fg)_7%,transparent)] hover:text-[var(--fg)]"
      }`}
      onClick={onClick}
    >
      {icon}
    </button>
  );

  const titlebar = once(() => (
    <div
      data-panel="titlebar"
      class="flex h-10 shrink-0 items-center gap-3 border-b border-border bg-[var(--surface)] px-3"
    >
      <div class="flex min-w-0 items-baseline gap-2">
        <span class="truncate text-[12.5px] font-semibold text-[var(--fg)]">
          {props.titlebar?.title}
        </span>
        <Show when={props.titlebar?.subtitle}>
          <span class="hidden truncate text-[11.5px] text-muted sm:inline">
            {props.titlebar?.subtitle}
          </span>
        </Show>
      </div>
      <div class="flex min-w-0 flex-1 justify-center px-3">
        <div class="w-full max-w-xl">{props.titlebar?.renderCenter?.()}</div>
      </div>
      <div class="flex shrink-0 items-center gap-0.5">
        {props.titlebar?.renderRight?.() ?? (
          <>
            {layoutButton("Toggle sidebar", sidebarVisible(), ctx.toggleSidebar, <SidebarIcon />)}
            {layoutButton("Toggle panel", panelVisible(), ctx.togglePanel, <BottomPanelIcon />)}
            <Show when={props.right}>
              {layoutButton("Toggle preview", rightVisible(), ctx.toggleRight, <RightPanelIcon />)}
            </Show>
          </>
        )}
      </div>
    </div>
  ));

  const shellKeydown = (event: KeyboardEvent) => {
    if (!(event.metaKey || event.ctrlKey)) return;
    const key = event.key.toLowerCase();
    if (key === "b") {
      event.preventDefault();
      ctx.toggleSidebar();
    } else if (key === "`") {
      event.preventDefault();
      ctx.togglePanel();
    } else if (
      key === "f" &&
      event.shiftKey &&
      sidebarViews().some((view) => view.id === "search")
    ) {
      event.preventDefault();
      selectView("search");
    }
  };

  onMount(() => {
    window.addEventListener("keydown", shellKeydown);
    onCleanup(() => window.removeEventListener("keydown", shellKeydown));
    createRenderEffect(() => {
      for (const [name, value] of Object.entries(props.attrs ?? {})) {
        const resolved = typeof value === "function" ? value() : value;
        if (resolved == null) rootEl.removeAttribute(name);
        else rootEl.setAttribute(name, resolved);
      }
    });
  });

  return (
    <div
      ref={rootEl}
      data-subsite={props.subsite}
      data-panels={props.panels.join(" ")}
      data-boot-state={props.bootState}
      data-chrome={props.chrome ?? "default"}
      style={ide() ? (props.styleVars ?? IDE_VARS) : props.styleVars}
      class={`relative flex h-full min-h-0 flex-col overflow-hidden bg-[var(--surface-2)] text-[var(--fg)] ${
        props.framed === false ? "" : "rounded-xl border border-border"
      }`}
    >
      <Show when={props.titlebar}>{titlebar()}</Show>
      {props.placeholder ? (
        <div class="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--surface-2)]">
          {props.placeholder}
        </div>
      ) : (
        <div class="flex min-h-0 flex-1 overflow-hidden">
          <Show when={showRail()}>
            <ActivityRail views={sidebarViews()} activeId={activeViewId()} onSelect={selectView} />
          </Show>
          <Show when={showSidebar()}>
            <div
              data-panel="sidebar"
              class="h-full shrink-0 overflow-hidden border-r border-border"
              style={{ width: `${activeView()?.width ?? 240}px` }}
            >
              {sidebar()}
            </div>
          </Show>
          <div class="min-w-0 flex-1 overflow-hidden">{center()}</div>
        </div>
      )}
      <StatusBar items={props.status ?? []} ctx={ctx} />
    </div>
  );
}
