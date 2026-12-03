import { Worker } from "node:worker_threads";

const worker = new Worker(new URL("./job.ts", import.meta.url));

worker.on("message", (value: unknown) => {
  console.log("from worker:", value);
  void worker.terminate();
});
worker.on("error", (err) => {
  console.error("worker failed:", err);
  process.exit(1);
});
worker.on("exit", (code) => console.log("worker exited cleanly"));
