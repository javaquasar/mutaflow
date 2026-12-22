import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  // React's plugin comes after TanStack Start's.
  plugins: [tanstackStart(), react()],
  // mutaflow is a file: link here, with a React of its own in the repository's
  // node_modules. An app that installs it from npm does not need this.
  resolve: { dedupe: ["react", "react-dom"] },
});
