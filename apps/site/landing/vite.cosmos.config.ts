import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import Icons from "unplugin-icons/vite";
import { siteIcons } from "../shared/icons.mjs";

// Vite config used only by React Cosmos (see cosmos.config.json). The Astro
// apps keep their own pipeline in astro.config.mjs.
export default defineConfig({
  plugins: [react(), tailwindcss(), siteIcons(Icons)],
  resolve: {
    dedupe: ["react", "react-dom"],
  },
});
