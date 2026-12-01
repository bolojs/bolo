/** @jsxImportSource solid-js */
import type { JSX } from "solid-js";

interface IconProps {
  class?: string;
}

const svg = (path: JSX.Element, viewBox = "0 0 16 16") =>
  function Icon(props: IconProps) {
    return (
      <svg
        aria-hidden="true"
        viewBox={viewBox}
        fill="none"
        stroke="currentColor"
        stroke-width="1.35"
        stroke-linecap="round"
        stroke-linejoin="round"
        class={props.class ?? "size-4"}
      >
        {path}
      </svg>
    );
  };

export const FilesIcon = svg(
  <>
    <path d="M2.5 3.5c0-.6.4-1 1-1h3l1 1.5h5c.6 0 1 .4 1 1v7c0 .6-.4 1-1 1h-9c-.6 0-1-.4-1-1v-8Z" />
  </>,
);

export const CollectionIcon = svg(
  <>
    <path d="M3 3.5h10v3H3v-3Z" />
    <path d="M3 8h10v3H3V8Z" />
    <path d="M5.5 6.5v1.5M5.5 11v1.5" />
    <path d="M3 12.5h10" />
  </>,
);

export const SearchIcon = svg(
  <>
    <circle cx="7" cy="7" r="4.5" />
    <path d="m10.5 10.5 3 3" />
  </>,
);

export const BrowserIcon = svg(
  <>
    <rect x="2" y="3" width="12" height="10" rx="1.4" />
    <path d="M2 6h12" />
    <path d="M4 4.6h.01M6 4.6h.01" />
  </>,
);

export const TerminalIcon = svg(
  <>
    <path d="m3.5 5 3 3-3 3" />
    <path d="M7.5 11.5h5" />
  </>,
);

export const SidebarIcon = svg(
  <>
    <rect x="2" y="3" width="12" height="10" rx="1" />
    <path d="M6.5 3v10" />
  </>,
);

export const BottomPanelIcon = svg(
  <>
    <rect x="2" y="3" width="12" height="10" rx="1" />
    <path d="M2 9.5h12" />
  </>,
);

export const RightPanelIcon = svg(
  <>
    <rect x="2" y="3" width="12" height="10" rx="1" />
    <path d="M9.5 3v10" />
  </>,
);

export const CloseIcon = svg(<path d="m4 4 8 8m0-8-8 8" />);

export const PlusIcon = svg(<path d="M8 3.5v9m-4.5-4.5h9" />);

export const ReloadIcon = svg(
  <>
    <path d="M13 8A5 5 0 1 1 8 3c1.7 0 3.2.8 4.1 2" />
    <path d="M12.8 2.4v3h-3" />
  </>,
);

export const ExternalIcon = svg(
  <>
    <path d="M6.5 3.5h-3v9h9v-3" />
    <path d="M9 3.5h3.5V7" />
    <path d="m12.5 3.5-6 6" />
  </>,
);

export const FileGlyphIcon = svg(
  <>
    <path d="M4 2.5h5l3 3v8H4v-11Z" />
    <path d="M9 2.5v3h3" />
  </>,
);

export const FolderGlyphIcon = svg(
  <>
    <path d="M2.5 4c0-.6.4-1 1-1h3l1 1.5h5c.6 0 1 .4 1 1V12c0 .6-.4 1-1 1h-9c-.6 0-1-.4-1-1V4Z" />
  </>,
);

export const SettingsIcon = svg(
  <>
    <circle cx="8" cy="8" r="2.5" />
    <path d="M8 1.8v1.5M8 12.7v1.5M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M1.8 8h1.5M12.7 8h1.5M3.6 12.4l1.1-1.1M11.3 4.7l1.1-1.1" />
  </>,
);
export const DownloadIcon = svg(
  <>
    <path d="M8 2.5v7m0 0 3-3m-3 3-3-3" />
    <path d="M3 10.5v3h10v-3" />
  </>,
);
export const SendIcon = svg(
  <>
    <path d="M2.5 8 13.5 2.5 10 13.5l-2-4.5-5.5-1Z" />
    <path d="m8 9 5.5-6.5" />
  </>,
);
export const CodeIcon = svg(
  <>
    <path d="m5.5 5-3 3 3 3M10.5 5l3 3-3 3" />
  </>,
);
