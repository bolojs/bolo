import IconExpress from "~icons/simple-icons/express";
import IconNpm from "~icons/logos/npm-icon";
import IconNodeJs from "~icons/logos/nodejs-icon";
import IconTypeScript from "~icons/logos/typescript-icon";
import { WordRoller } from "../motion/WordRoller";

// Only runtimes bolo actually runs: Node.js, Express, TypeScript and npm all
// pass the nightly matrix. Icon components live here (not in index.astro)
// because island props must be serializable.
const WORDS = [
  { label: "Node.js", Icon: IconNodeJs },
  { label: "Express", Icon: IconExpress },
  { label: "TypeScript", Icon: IconTypeScript },
  { label: "npm", Icon: IconNpm },
];

/** Hero headline roller with the approved product marks. */
export const HeroRoller = () => <WordRoller words={WORDS} />;
