import { useState } from "react";
import IconNodejs from "~icons/logos/nodejs-icon";
import IconExpress from "~icons/simple-icons/express";
import IconNpm from "~icons/logos/npm";
import IconTypescript from "~icons/logos/typescript-icon";

export type ExampleEnv = "/sandbox" | "/app" | "/ide" | "/vibe";

export interface Example {
  title: string;
  description: string;
  /** Command shown on the card, run when the environment opens. */
  command: string;
  snippet: string;
  /** Filter group. */
  group: "servers" | "packages" | "tooling";
  /** Real environment the card opens. */
  href: ExampleEnv;
  icon: React.ReactNode;
}

const EXAMPLES: Example[] = [
  {
    title: "HTTP server",
    description: "A Node http server answering on localhost.",
    command: "node server.js",
    snippet: 'createServer((req, res) =>\n  res.end("hello"))\n  .listen(3000)',
    group: "servers",
    href: "/sandbox",
    icon: <IconNodejs />,
  },
  {
    title: "Express API",
    description: "Routes, JSON and middleware, served in the tab.",
    command: "node app.js",
    snippet: 'const app = express()\napp.get("/", (q, r) =>\n  r.json({ ok: true }))',
    group: "servers",
    href: "/sandbox",
    icon: <IconExpress />,
  },
  {
    title: "Install a package",
    description: "Resolve and install from the npm registry.",
    command: "npm install chalk",
    snippet: 'import chalk from "chalk"\nconsole.log(\n  chalk.green("ok"))',
    group: "packages",
    href: "/sandbox",
    icon: <IconNpm />,
  },
  {
    title: "TypeScript",
    description: "Type-check and run .ts files directly.",
    command: "tsc && node out.js",
    snippet: 'const greet = (n: string)\n  => `hi ${n}`\nconsole.log(greet("tab"))',
    group: "tooling",
    href: "/sandbox",
    icon: <IconTypescript />,
  },
  {
    title: "Worker threads",
    description: "Parallel work with node:worker_threads.",
    command: "node workers.js",
    snippet: 'new Worker("./job.js", {\n  workerData: 42\n})',
    group: "tooling",
    href: "/app",
    icon: <IconNodejs />,
  },
  {
    title: "Test suite",
    description: "Run a vitest suite and read the report.",
    command: "vitest run",
    snippet: 'test("adds", () =>\n  expect(1 + 1)\n    .toBe(2))',
    group: "tooling",
    href: "/ide",
    icon: <IconNpm />,
  },
];

const FILTERS = [
  { value: "all", label: "All" },
  { value: "servers", label: "Servers" },
  { value: "packages", label: "Packages" },
  { value: "tooling", label: "Tooling" },
] as const;

type Filter = (typeof FILTERS)[number]["value"];

/** `/examples`: card catalog of things that already run in the tab. */
export const ExamplesGrid = () => {
  const [filter, setFilter] = useState<Filter>("all");
  const visible = filter === "all" ? EXAMPLES : EXAMPLES.filter((e) => e.group === filter);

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
          <a key={e.title} className="landing-ecard" href={`${e.href}/`}>
            <div className="snip">{e.snippet}</div>
            <div className="eb">
              <h3>
                {e.icon}
                {e.title}
              </h3>
              <p>{e.description}</p>
              <div className="row">
                <span className="run">{e.command}</span>
                <span className="open">Open &rarr;</span>
              </div>
            </div>
          </a>
        ))}
      </div>
    </>
  );
};
