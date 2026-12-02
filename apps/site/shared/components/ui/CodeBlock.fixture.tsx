import { CodeBlock } from "./CodeBlock";

const CODE = `import { createServer } from "node:http";

createServer((req, res) => {
  res.end("hello from this tab");
}).listen(3000);`;

export default {
  File: <CodeBlock filename="server.js" code={CODE} />,
  Bare: <CodeBlock code={CODE} lineNumbers={false} />,
  Small: <CodeBlock filename="app.ts" size="sm" code={`const boot = async () => {};`} />,
};
