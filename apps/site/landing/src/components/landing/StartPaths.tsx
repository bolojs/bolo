import IconCodeXml from "~icons/lucide/code-xml";
import IconFolderGit from "~icons/lucide/folder-git-2";
import IconPlay from "~icons/lucide/play";
import { IconTile } from "../../../../shared/components/ui/IconTile";
import { TextLink } from "../../../../shared/components/ui/TextLink";
import { SectionHeading } from "../../../../shared/components/site/SectionHeading";

const RUNS = [
  { cmd: "node server.js", tag: "HTTP server", href: "/sandbox/" },
  { cmd: "npm install chalk", tag: "packages", href: "/sandbox/" },
  { cmd: "npm run dev", tag: "Vite app", href: "/ide/" },
];

/** "From project to running in seconds": the three entry flows. */
export const StartPaths = () => (
  <section className="landing-sec" aria-labelledby="paths-title">
    <div className="site-wrap">
      <SectionHeading
        id="paths-title"
        title="From project to running in seconds."
        lead="Three ways in, depending on what you already have."
      />
      <div className="landing-paths">
        <article className="landing-path-card">
          <IconTile>
            <IconFolderGit />
          </IconTile>
          <h3>Bring your project</h3>
          <p>Open the IDE and clone a public repository from its terminal. It installs and boots in the tab.</p>
          <div className="landing-path-foot">
            <TextLink href="/ide/">Open the IDE</TextLink>
          </div>
        </article>
        <article className="landing-path-card">
          <IconTile>
            <IconPlay />
          </IconTile>
          <h3>Start from an example</h3>
          <p>Open one that already runs, then change it.</p>
          <div className="landing-path-runs">
            {RUNS.map((r) => (
              <a key={r.cmd} href={r.href}>
                <code>{r.cmd}</code>
                <span>{r.tag}</span>
              </a>
            ))}
          </div>
        </article>
        <article className="landing-path-card">
          <IconTile>
            <IconCodeXml />
          </IconTile>
          <h3>Embed it in your product</h3>
          <p>The same runtime as this page, as a library for docs, IDEs and agent products.</p>
          <div className="landing-path-foot">
            <code className="landing-path-install">pnpm add @bolojs/runtime</code>
            <TextLink href="/docs/getting-started/">Embedding guide</TextLink>
          </div>
        </article>
      </div>
    </div>
  </section>
);
