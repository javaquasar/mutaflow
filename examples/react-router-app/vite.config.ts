import { reactRouter } from "@react-router/dev/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [reactRouter()],
  // mutaflow is a file: link here, with a React of its own in the repository's
  // node_modules. An app that installs it from npm does not need this.
  resolve: { dedupe: ["react", "react-dom"] },
});
