import { useState } from "react";
import IconNodejs from "~icons/logos/nodejs-icon";
import IconExpress from "~icons/simple-icons/express";
import IconNpm from "~icons/logos/npm";
import IconTypescript from "~icons/logos/typescript-icon";
import IconCode from "~icons/lucide/code";
import IconBot from "~icons/lucide/bot";
import IconPanelsTopLeft from "~icons/lucide/panels-top-left";
import { SANDBOX_EXAMPLES, type SandboxExample } from "../../examples/registry";

const EXAMPLE_ICONS: Record<string, React.ReactNode> = {
  "hello-typescript": <IconTypescript />,
  "http-server": <IconNodejs />,
  "express-api": <IconExpress />,
  "npm-package": <IconNpm />,
  "worker-threads": <IconNodejs />,
};

const FILTERS = [
  { value: "all", label: "All" },
  { value: "servers", label: "Servers" },
  { value: "packages", label: "Packages" },
  { value: "tooling", label: "Tooling" },
] as const;

type Filter = (typeof FILTERS)[number]["value"];

interface CatalogApp {
  title: string;
  description: string;
  href: string;
  icon: React.ReactNode;
}

const APPS: CatalogApp[] = [
  {
    title: "App workbench",
    description:
      "An API client over the in-browser backend: routes live as files in the runtime, requests run against them through the service worker, and responses are inspected beside the editor.",
    href: "/app/",
    icon: <IconPanelsTopLeft />,
  },
  {
    title: "IDE",
    description:
      "A full project workspace — file tree, editor tabs, shell and live preview. Start from a Vite or Next.js template and build a real app without leaving the tab.",
    href: "/ide/",
    icon: <IconCode />,
  },
  {
    title: "Vibe",
    description:
      "An agentic workspace: an AI assistant writes into the same VFS the explorer, editor, terminal and preview expose, so every change is visible live.",
    href: "/vibe/",
    icon: <IconBot />,
  },
];

const exampleHref = (example: SandboxExample) => `/sandbox/?example=${example.id}`;

/** `/examples`: runnable sandbox snippets plus the catalog apps, honestly labelled. */
export const ExamplesGrid = () => {
  const [filter, setFilter] = useState<Filter>("all");
  const visible =
    filter === "all" ? SANDBOX_EXAMPLES : SANDBOX_EXAMPLES.filter((e) => e.group === filter);

  return (
    <>
      <div className="landing-filters" role="radiogroup" aria-label="Filter examples">
        {FILTERS.map((f) => (
          <button
            key={f.value}
            type="button"
            role="radio"
            aria-checked={filter === f.value}
            className={filter === f.value ? "landing-filter-chip is-on" : "landing-filter-chip"}
            onClick={() => setFilter(f.value)}
          >
            {f.label}
          </button>
        ))}
      </div>
      <div className="landing-ecards">
        {visible.map((e) => (
          <a key={e.id} className="landing-ecard" href={exampleHref(e)}>
            <div className="snip">{e.snippet}</div>
            <div className="eb">
              <h3>{EXAMPLE_ICONS[e.id]}
                {e.title}
              </h3>
              <p>{e.description}</p>
              <div className="row">
                <span className="run">{e.commands.join(" && ")}</span>
                <span className="open">Open &rarr;</span>
              </div>
            </div>
          </a>
        ))}
      </div>

      <h2 className="landing-apps-title">Apps</h2>
      <p className="landing-apps-sub">
        Full workspaces rather than single scripts — each opens its own environment.
      </p>
      <div className="landing-ecards">
        {APPS.map((app) => (
          <a key={app.href} className="landing-ecard" href={app.href}>
            <div className="eb">
              <h3>{app.icon}
                {app.title}
              </h3>
              <p>{app.description}</p>
              <div className="row">
                <span className="open">Open &rarr;</span>
              </div>
            </div>
          </a>
        ))}
      </div>
    </>
  );
};
