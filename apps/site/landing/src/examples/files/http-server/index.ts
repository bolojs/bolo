import { createServer } from "node:http";

const server = createServer((_req, res) => {
  res.writeHead(200, { "content-type": "text/plain" });
  res.end("hello from the sandbox server");
});

server.listen(3000, () => console.log("sandbox server listening on 3000"));
