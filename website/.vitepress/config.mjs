import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitepress";

const base = process.env.DOCS_BASE ?? "/mutaflow/";

// Written by scripts/sync.mjs, which `npm run dev` and `npm run build` run first.
const generated = JSON.parse(readFileSync(new URL("./generated.json", import.meta.url), "utf8"));

const repo = (path) => fileURLToPath(new URL(`../../${path}`, import.meta.url));

const groups = [...new Set(generated.features.map((page) => page.group))];

export default defineConfig({
  title: "Mutaflow",
  description:
    "Mutations that survive real users: optimistic UI, retries, conflicts, offline queues and cache invalidation for React and Next.js, declared once and tested like code.",
  // Served at https://javaquasar.github.io/mutaflow/; DOCS_BASE overrides it, e.g. "/" for a custom domain.
  base,
  cleanUrls: true,
  // Playwright writes Markdown reports there: they are not pages.
  srcExclude: ["test-results/**", "playwright-report/**"],
  // The default light theme (github-light) colors code below 4.5:1 contrast.
  markdown: { theme: { light: "github-light-high-contrast", dark: "github-dark" } },
  lastUpdated: true,
  head: [
    ["meta", { name: "theme-color", content: "#2563eb" }],
    ["link", { rel: "icon", type: "image/svg+xml", href: `${base}favicon.svg` }],
  ],
  vite: {
    // The live demo (demo.md) imports the packages from their sources, so the
    // site needs no build of the repository, and shows the code of this commit.
    resolve: {
      alias: [
        { find: /^mutaflow$/, replacement: repo("packages/mutaflow/src/index.ts") },
        { find: /^mutaflow\/(.+)$/, replacement: repo("packages/mutaflow/src/$1.ts") },
        { find: /^@mutaflow\/devtools$/, replacement: repo("packages/devtools/src/index.tsx") },
      ],
      // The sources import React from outside website/: use the site's copy.
      dedupe: ["react", "react-dom"],
    },
    esbuild: { jsx: "automatic" },
    server: { fs: { allow: [repo("")] } },
  },
  themeConfig: {
    nav: [
      { text: "Guide", link: "/guide/introduction" },
      { text: "Demo", link: "/demo" },
      { text: "Features", link: generated.features[0].link },
      { text: "Packages", items: generated.packages },
      { text: "API", items: generated.api },
      { text: "Changelog", link: "https://github.com/javaquasar/mutaflow/blob/main/CHANGELOG.md" },
    ],
    // No group is collapsible: the default theme makes a collapsible group's
    // title a role="button" around its link, which screen readers cannot use.
    sidebar: {
      "/": [
        {
          text: "Guide",
          items: [
            { text: "Introduction", link: "/guide/introduction" },
            { text: "Tutorial", link: "/guide/tutorial" },
            { text: "Getting Started", link: "/guide/getting-started" },
            { text: "Live Demo", link: "/demo" },
            { text: "How a Run Works", link: "/guide/lifecycle" },
            { text: "Concepts", link: "/guide/concepts" },
            { text: "Production Checklist", link: "/guide/production" },
          ],
        },
        ...groups.map((group) => ({
          text: group,
          items: generated.features.filter((page) => page.group === group).map(({ text, link }) => ({ text, link })),
        })),
        { text: "Recipes", items: generated.recipes },
        { text: "Migration", items: generated.migration },
        { text: "Packages", items: generated.packages },
        { text: "API Reference", items: generated.api },
      ],
    },
    socialLinks: [{ icon: "github", link: "https://github.com/javaquasar/mutaflow" }],
    search: { provider: "local" },
    outline: { level: [2, 3] },
    editLink: {
      pattern: "https://github.com/javaquasar/mutaflow/edit/main/website/:path",
      text: "Edit this page on GitHub",
    },
    footer: {
      message: "Released under the MIT License.",
      copyright: "Mutaflow contributors",
    },
  },
});
