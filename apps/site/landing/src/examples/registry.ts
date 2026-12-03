import helloIndex from "./files/hello/index.ts?raw";
import helloPackage from "./files/hello/package.json?raw";
import serverIndex from "./files/http-server/index.ts?raw";
import serverPackage from "./files/http-server/package.json?raw";
import expressIndex from "./files/express/index.ts?raw";
import expressPackage from "./files/express/package.json?raw";
import chalkIndex from "./files/chalk/index.ts?raw";
import chalkPackage from "./files/chalk/package.json?raw";
import workersIndex from "./files/worker-threads/index.ts?raw";
import workersJob from "./files/worker-threads/job.ts?raw";
import workersPackage from "./files/worker-threads/package.json?raw";

/**
 * Shared catalog of runnable sandbox examples. The /examples cards and the
 * /sandbox example picker both read from this registry, so a card always
 * opens the exact code it advertises (`/sandbox/?example=<id>`).
 */
export interface SandboxExample {
  id: string;
  title: string;
  description: string;
  /** Filter group on /examples. */
  group: "servers" | "packages" | "tooling";
  /** Project-relative entry file shown in the editor. */
  entry: string;
  /** Every file mounted into the container, entry included. */
  files: Record<string, string>;
  /**
   * Commands run in order after the example loads (one spawn line each, e.g.
   * "npm install chalk" then "node index.ts"). The last command runs `entry`.
   */
  commands: string[];
  /** Short code preview rendered on the /examples card. */
  snippet: string;
}

export const SANDBOX_EXAMPLES: SandboxExample[] = [
  {
    id: "hello-typescript",
    title: "TypeScript",
    description: "Types and plain JS in one .ts file, run directly by node.",
    group: "tooling",
    entry: "index.ts",
    files: { "package.json": helloPackage, "index.ts": helloIndex },
    commands: ["node index.ts"],
    snippet: 'interface User { name: string }\nconst greet = (u: User)\n  => `hi ${u.name}`\nconsole.log(greet({ name: "tab" }))',
  },
  {
    id: "http-server",
    title: "HTTP server",
    description: "A node:http server answering on localhost, with live preview.",
    group: "servers",
    entry: "index.ts",
    files: { "package.json": serverPackage, "index.ts": serverIndex },
    commands: ["node index.ts"],
    snippet: 'createServer((req, res) =>\n  res.end("hello"))\n  .listen(3000)',
  },
  {
    id: "express-api",
    title: "Express API",
    description: "Install express from the registry and serve JSON in the tab.",
    group: "servers",
    entry: "index.ts",
    files: { "package.json": expressPackage, "index.ts": expressIndex },
    commands: ["npm install express", "node index.ts"],
    snippet: 'const app = express()\napp.get("/", (_q, r) =>\n  r.json({ ok: true }))',
  },
  {
    id: "npm-package",
    title: "Install a package",
    description: "Resolve chalk from the npm registry, then use it.",
    group: "packages",
    entry: "index.ts",
    files: { "package.json": chalkPackage, "index.ts": chalkIndex },
    commands: ["npm install chalk", "node index.ts"],
    snippet: 'import chalk from "chalk"\nconsole.log(\n  chalk.green("ok"))',
  },
  {
    id: "worker-threads",
    title: "Worker threads",
    description: "Offload work to a node:worker_threads worker.",
    group: "tooling",
    entry: "index.ts",
    files: {
      "package.json": workersPackage,
      "index.ts": workersIndex,
      "job.ts": workersJob,
    },
    commands: ["node index.ts"],
    snippet: 'new Worker("./job.ts", {\n  workerData: 21\n})',
  },
];

export const DEFAULT_EXAMPLE_ID = "hello-typescript";

export const exampleById = (id: string | null | undefined): SandboxExample =>
  SANDBOX_EXAMPLES.find((e) => e.id === id) ??
  SANDBOX_EXAMPLES.find((e) => e.id === DEFAULT_EXAMPLE_ID)!;
