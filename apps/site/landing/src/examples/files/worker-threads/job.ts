import { parentPort } from "node:worker_threads";

const doubled = (n: number): number => n * 2;

parentPort?.postMessage(`job.ts doubled 21 -> ${doubled(21)}`);
