/** @jsxImportSource solid-js */
import { createSignal, Show } from "solid-js";
import type { BrowserContainer } from "@bolojs/runtime";
import { createVibeChat } from "../ai/chat";
import {
  clearStoredApiKey,
  getStoredApiKey,
  getStoredModelId,
  getStoredProvider,
  setStoredApiKey,
  setStoredModelId,
  setStoredProvider,
} from "../ai/providers";
import { deleteProjectSnapshot } from "../persist";
import { exportProjectZip } from "../exportZip";
import VibeChat from "./VibeChat";
import ConfigDialog, { type VibeConfig } from "./ConfigDialog";
import { DownloadIcon, ReloadIcon, SettingsIcon } from "../../workbench/icons";

interface Props {
  getContainer: () => BrowserContainer | undefined;
  onOutput(line: string): void;
  onDevServer?: () => void;
  onTurnComplete?: () => void;
  ready: boolean;
}

export default function VibeApp(props: Props) {
  const [config, setConfig] = createSignal<VibeConfig>({
    provider: getStoredProvider(),
    apiKey: getStoredApiKey() ?? "",
    modelId: getStoredModelId(),
  });
  const [configOpen, setConfigOpen] = createSignal(false);

  const chat = createVibeChat({
    getContainer: props.getContainer,
    provider: () => config().provider,
    apiKey: () => config().apiKey || null,
    modelId: () => config().modelId,
    onOutput: (line) => props.onOutput(line),
    onDevServer: () => props.onDevServer?.(),
    onTurnComplete: () => props.onTurnComplete?.(),
  });

  const canSend = () => props.ready && (config().provider === "mock" || config().apiKey.length > 0);
  const placeholder = () =>
    !props.ready
      ? "Booting the sandbox…"
      : canSend()
        ? "Describe what to build or change…"
        : "Open Settings to set a provider or an OpenRouter API key…";

  const saveConfig = (next: VibeConfig) => {
    setConfig(next);
    setStoredProvider(next.provider);
    setStoredModelId(next.modelId);
    if (next.apiKey) setStoredApiKey(next.apiKey);
    else clearStoredApiKey();
    setConfigOpen(false);
  };

  const handleExport = async () => {
    const container = props.getContainer();
    if (!container) return;
    const blob = await exportProjectZip(container);
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "bolo-vibe-project.zip";
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const handleReset = async () => {
    if (!window.confirm("Delete the saved project from this browser? The page will reload."))
      return;
    await deleteProjectSnapshot("default").catch(() => {});
    localStorage.removeItem("bolo-vibe:restore-skipped");
    location.reload();
  };

  return (
    <div class="flex h-full min-h-0 flex-col">
      <div class="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3">
        <div class="grid size-7 place-items-center rounded-md bg-[var(--accent)] text-[13px] font-bold text-white">
          V
        </div>
        <div class="min-w-0 flex-1">
          <div class="truncate text-[12.5px] font-semibold text-[var(--fg)]">Vibe builder</div>
          <div class="truncate font-mono text-[10.5px] text-muted">
            {config().provider === "mock" ? "mock provider" : config().modelId}
          </div>
        </div>
        <button
          type="button"
          aria-label="Provider settings"
          title="Provider settings"
          class="grid size-7 place-items-center rounded text-muted transition-colors hover:bg-[color-mix(in_srgb,var(--fg)_7%,transparent)] hover:text-[var(--fg)]"
          onClick={() => setConfigOpen(true)}
          data-testid="open-config"
        >
          <SettingsIcon class="size-4" />
        </button>
        <button
          type="button"
          aria-label="Export project zip"
          title="Export project zip"
          class="grid size-7 place-items-center rounded text-muted transition-colors hover:bg-[color-mix(in_srgb,var(--fg)_7%,transparent)] hover:text-[var(--fg)] disabled:opacity-40"
          disabled={!props.ready}
          onClick={() => void handleExport()}
        >
          <DownloadIcon class="size-4" />
        </button>
        <button
          type="button"
          aria-label="Reset project"
          title="Reset project"
          class="grid size-7 place-items-center rounded text-muted transition-colors hover:bg-[color-mix(in_srgb,var(--danger)_12%,transparent)] hover:text-[var(--danger)]"
          onClick={() => void handleReset()}
        >
          <ReloadIcon class="size-4" />
        </button>
      </div>
      <div
        class="flex h-7 shrink-0 items-center gap-1.5 border-b border-border px-3 text-[10.5px] text-muted"
        data-testid="key-banner"
      >
        <span class="text-[var(--success)]">●</span>
        <span class="truncate">API keys stay in this browser; bolo never receives them.</span>
      </div>
      <div class="min-h-0 flex-1">
        <VibeChat chat={chat} canSend={canSend()} placeholder={placeholder()} />
      </div>
      <Show when={configOpen()}>
        <ConfigDialog
          initial={config()}
          onSave={saveConfig}
          onCancel={() => setConfigOpen(false)}
        />
      </Show>
    </div>
  );
}
