import { getRequestListener } from "@hono/node-server";
import react from "@vitejs/plugin-react";
import { defineConfig, type Connect, type Plugin } from "vite";

import { api } from "./server/api.ts";

// The API runs inside `vite` and `vite preview`, so the example is one command.
function apiPlugin(): Plugin {
  const listener = getRequestListener(api.fetch);
  const use = (middlewares: Connect.Server) => {
    middlewares.use((request, response, next) => (request.url?.startsWith("/api/") ? void listener(request, response) : next()));
  };

  return {
    name: "example-api",
    configureServer: (server) => use(server.middlewares),
    configurePreviewServer: (server) => use(server.middlewares),
  };
}

export default defineConfig({
  plugins: [react(), apiPlugin()],
  // mutaflow is a file: link here, with a React of its own in the repository's
  // node_modules. An app that installs it from npm does not need this.
  resolve: { dedupe: ["react", "react-dom"] },
});
