import IconBookOpen from "~icons/lucide/book-open";
import { Button } from "../../../../shared/components/ui/Button";
import { CodeBlock } from "../../../../shared/components/ui/CodeBlock";

const CODE = `import { boot } from "@bolojs/runtime";

const container = await boot();
await container.mount(files);
container.spawn("node", ["server.js"]);`;

/** Embedding pitch with the four-line API. */
export const EmbedSection = () => (
  <section className="landing-sec" aria-labelledby="embed-title">
    <div className="site-wrap landing-embed">
      <div>
        <h2 className="display-2" id="embed-title">
          Turn documentation into a runnable product.
        </h2>
        <p>
          Let readers run examples where they find them. Boot a container, mount files, spawn a process. Four lines, no
          backend to operate.
        </p>
        <div className="landing-actions">
          <Button variant="ghost" href="/docs/api/" icon={<IconBookOpen />}>
            Read the API reference
          </Button>
        </div>
      </div>
      <CodeBlock filename="app.ts" code={CODE} />
    </div>
  </section>
);
