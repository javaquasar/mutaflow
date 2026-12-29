// Builds the generated pages of the site from the sources the repository
// already keeps up to date: the sections of docs/FEATURES.md become feature
// pages, the READMEs of the other packages become package pages, docs/ becomes
// guide pages, and api/*.md becomes the API reference. The hand-written pages
// (index.md, guide/*.md) stay as they are.
//
//   node scripts/sync.mjs     writes the pages and .vitepress/generated.json
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_URL = "https://github.com/javaquasar/mutaflow";
const SITE_URL = "https://javaquasar.github.io/mutaflow";

/** The source of the feature pages. */
const FEATURES_FILE = "docs/FEATURES.md";

/**
 * Where each `## ` section of docs/FEATURES.md goes. A section that is not
 * listed here fails the sync, so new functionality cannot be left out of the
 * site.
 */
export const FEATURE_PAGES = [
  { group: "Basics", slug: "quick-start", title: "Quick Start", sections: ["Install", "Quick Start"] },
  { group: "Basics", slug: "mutations", title: "One Definition per Mutation", sections: ["One Definition per Mutation"] },
  { group: "Basics", slug: "concurrency", title: "Concurrent Runs", sections: ["Concurrent Runs"] },
  { group: "Basics", slug: "undo", title: "Undo Window", sections: ["Undo Window"] },
  { group: "Basics", slug: "mutation-state", title: "Mutation State Anywhere", sections: ["Mutation State Anywhere"] },
  { group: "Basics", slug: "optimistic-layers", title: "Optimistic Layers", sections: ["Optimistic Layers"] },
  { group: "Basics", slug: "temporary-ids", title: "Temporary Ids", sections: ["Temporary Ids"] },
  { group: "Reliability", slug: "idempotency", title: "Idempotent Retries", sections: ["Idempotent Retries"] },
  { group: "Reliability", slug: "outbox", title: "Offline Outbox", sections: ["Offline Outbox"] },
  { group: "Reliability", slug: "tabs", title: "Several Tabs", sections: ["Several Tabs"] },
  { group: "Reliability", slug: "react-native", title: "React Native and Expo", sections: ["React Native and Expo"] },
  { group: "Reliability", slug: "conflicts", title: "Conflicts and Merging", sections: ["Conflicts"] },
  { group: "Reliability", slug: "sagas", title: "Sagas", sections: ["Multi-step Mutations (Sagas)"] },
  { group: "Reliability", slug: "server-guards", title: "Server Guards", sections: ["Server Guards"] },
  { group: "Reliability", slug: "postgres", title: "Postgres Instead of Redis", sections: ["Postgres Instead of Redis"] },
  { group: "Scale", slug: "coalescing-batching", title: "Coalescing and Batching", sections: ["Fewer Requests"] },
  { group: "Scale", slug: "realtime", title: "Realtime Invalidations", sections: ["Realtime: Other Users' Changes"] },
  { group: "Testing and Debugging", slug: "cache-coverage", title: "Cache Coverage", sections: ["Cache Coverage"] },
  { group: "Testing and Debugging", slug: "record-replay", title: "Record, Replay and Fuzz", sections: ["Record and Replay"] },
  { group: "Testing and Debugging", slug: "fault-injection", title: "Fault Injection", sections: ["Fault Injection"] },
  { group: "Integrations", slug: "http", title: "Other Frameworks: HTTP", sections: ["Other Frameworks: HTTP"] },
  { group: "Integrations", slug: "query-caches", title: "TanStack Query and SWR", sections: ["TanStack Query and SWR"] },
  { group: "Integrations", slug: "bundle-size", title: "Bundle Size", sections: ["Bundle Size"] },
  { group: "Integrations", slug: "comparison", title: "Comparison", sections: ["Why Mutaflow", "Comparison"] },
  { group: "Integrations", slug: "entry-points", title: "Entry Points", sections: ["Key Surfaces", "Ecosystem"] },
];

export const PACKAGE_PAGES = [
  { slug: "devtools", title: "@mutaflow/devtools", source: "packages/devtools/README.md" },
  { slug: "testkit", title: "@mutaflow/testkit", source: "packages/testkit/README.md" },
  { slug: "eslint-plugin", title: "@mutaflow/eslint-plugin", source: "packages/eslint-plugin/README.md" },
];

export const API_PAGES = [
  { slug: "mutaflow", title: "mutaflow", source: "api/mutaflow.api.md" },
  { slug: "devtools", title: "@mutaflow/devtools", source: "api/devtools.api.md" },
  { slug: "testkit", title: "@mutaflow/testkit", source: "api/testkit.api.md" },
  { slug: "eslint-plugin", title: "@mutaflow/eslint-plugin", source: "api/eslint-plugin.api.md" },
];

/** GitHub's heading anchors: lower case, punctuation dropped, spaces to dashes. */
export function slugify(heading) {
  return heading
    .trim()
    .toLowerCase()
    .replace(/`/g, "")
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");
}

/** Splits markdown at `## ` headings, outside code fences. */
export function splitSections(markdown) {
  const sections = [];
  let current = { title: "", lines: [] };
  let fence = false;

  for (const line of markdown.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    if (/^(```|~~~)/.test(line)) fence = !fence;

    if (!fence && line.startsWith("## ")) {
      sections.push(current);
      current = { title: line.slice(3).trim(), lines: [] };
      continue;
    }

    current.lines.push(line);
  }

  sections.push(current);
  return sections.map((section) => ({ title: section.title, body: section.lines.join("\n").trim() }));
}

/** Lists the headings (## and deeper) of markdown outside code fences. */
function headings(markdown) {
  const found = [];
  let fence = false;

  for (const line of markdown.split(/\r?\n/)) {
    if (/^(```|~~~)/.test(line)) fence = !fence;
    const match = !fence && /^#{2,6}\s+(.*)$/.exec(line);
    if (match) found.push(match[1]);
  }

  return found;
}

/**
 * Makes the links of a page work on the site: anchors of docs/FEATURES.md point to
 * the page that has the heading now, and links relative to the repository
 * point to GitHub.
 */
export function rewriteLinks(markdown, { anchors, sourceDir }) {
  let fence = false;

  return markdown
    .split("\n")
    .map((line) => {
      if (/^(```|~~~)/.test(line)) fence = !fence;
      if (fence) return line;

      return line.replace(/(!?)\[([^\]]*)\]\(([^)\s]+)\)/g, (match, bang, text, href) => {
        if (/^(https?:|mailto:)/.test(href)) return match;

        if (href.startsWith("#")) {
          const target = anchors.get(href.slice(1));
          return target ? `${bang}[${text}](${target})` : match;
        }

        const path = join(sourceDir, href).replace(/\\/g, "/").replace(/^\.\//, "");
        // A section of docs/FEATURES.md is a page here.
        const [file, anchor] = path.split("#");
        if (file === FEATURES_FILE && anchors.has(anchor)) return `${bang}[${text}](${anchors.get(anchor)})`;

        // Any other file of the repository: show it on GitHub.
        const kind = bang ? "raw" : "blob";
        return kind === "raw"
          ? `${bang}[${text}](https://raw.githubusercontent.com/javaquasar/mutaflow/main/${path})`
          : `${bang}[${text}](${REPO_URL}/blob/main/${path})`;
      });
    })
    .join("\n");
}

/**
 * Vue compiles markdown pages as templates: `{{` outside code would be read
 * as an interpolation. Pages from the READMEs are shown as written.
 */
function escapeVue(markdown) {
  let fence = false;

  return markdown
    .split("\n")
    .map((line) => {
      if (/^(```|~~~)/.test(line)) fence = !fence;
      if (fence) return line;
      // Inline code is escaped by VitePress; only bare text needs it.
      return line
        .split(/(`[^`]*`)/)
        .map((part, index) => (index % 2 === 1 ? part : part.replace(/\{\{/g, "&#123;&#123;")))
        .join("");
    })
    .join("\n");
}

function editLink(source) {
  return `\n\n---\n\n<sub>This page is generated from [${source}](${REPO_URL}/blob/main/${source}). Edit it there.</sub>\n`;
}

/** Writes the generated pages under `out` and returns what it wrote. */
export function syncDocs({ root, out }) {
  const features = readFileSync(join(root, FEATURES_FILE), "utf8");
  const sections = splitSections(features).filter((section) => section.title);
  const byTitle = new Map(sections.map((section) => [section.title, section]));

  const mapped = new Set(FEATURE_PAGES.flatMap((page) => page.sections));
  const unmapped = sections.map((section) => section.title).filter((title) => !mapped.has(title));
  if (unmapped.length > 0) {
    throw new Error(`sync: ${FEATURES_FILE} sections with no page: ${unmapped.join(", ")}. Add them to FEATURE_PAGES.`);
  }
  const missing = [...mapped].filter((title) => !byTitle.has(title));
  if (missing.length > 0) {
    throw new Error(`sync: FEATURE_PAGES lists sections ${FEATURES_FILE} does not have: ${missing.join(", ")}.`);
  }

  // Every heading of docs/FEATURES.md, by anchor, to its place on the site.
  const anchors = new Map();
  for (const page of FEATURE_PAGES) {
    for (const [index, title] of page.sections.entries()) {
      // The first section's heading is the page title, which may read differently: link to the page.
      anchors.set(slugify(title), index === 0 ? `/features/${page.slug}` : `/features/${page.slug}#${slugify(title)}`);
      for (const heading of headings(byTitle.get(title).body)) {
        anchors.set(slugify(heading), `/features/${page.slug}#${slugify(heading)}`);
      }
    }
  }

  for (const dir of ["features", "packages", "api", "recipes", "migration"]) {
    rmSync(join(out, dir), { recursive: true, force: true });
    mkdirSync(join(out, dir), { recursive: true });
  }

  const written = [];
  const write = (path, text) => {
    mkdirSync(dirname(join(out, path)), { recursive: true });
    // Generated pages are edited at their source (see the note at their end), not here.
    writeFileSync(
      join(out, path),
      path.endsWith(".md")
        ? `---
editLink: false
---

${text}`
        : text,
    );
    written.push(path);
  };

  for (const page of FEATURE_PAGES) {
    const body = page.sections
      .map((title, index) => {
        const text = byTitle.get(title).body;
        // The page title is the first section's; the others keep theirs.
        return index === 0 ? text : `## ${title}\n\n${text}`;
      })
      .join("\n\n");
    const markdown = rewriteLinks(body, { anchors, sourceDir: dirname(FEATURES_FILE) });
    write(`features/${page.slug}.md`, `# ${page.title}\n\n${escapeVue(markdown)}${editLink(FEATURES_FILE)}`);
  }

  for (const page of PACKAGE_PAGES) {
    const text = readFileSync(join(root, page.source), "utf8").replace(/^\uFEFF/, "");
    const markdown = rewriteLinks(text, { anchors, sourceDir: dirname(page.source) });
    write(`packages/${page.slug}.md`, `${escapeVue(markdown).trim()}${editLink(page.source)}`);
  }

  for (const page of API_PAGES) {
    const text = readFileSync(join(root, page.source), "utf8").replace(/^\uFEFF/, "");
    write(`api/${page.slug}.md`, `${escapeVue(text).trim()}${editLink(page.source)}`);
  }

  const concepts = readFileSync(join(root, "docs/CONCEPTS.md"), "utf8").replace(/^\uFEFF/, "");
  write("guide/concepts.md", `${escapeVue(rewriteLinks(concepts, { anchors, sourceDir: "docs" })).trim()}${editLink("docs/CONCEPTS.md")}`);

  // docs/recipes and docs/migration: one page per file, titled by its first heading.
  const guides = {};
  for (const dir of ["recipes", "migration"]) {
    guides[dir] = [];
    const files = readdirSync(join(root, "docs", dir))
      .filter((name) => name.endsWith(".md"))
      .sort();
    const pages = files.map((name) => ({ source: `docs/${dir}/${name}`, slug: name.replace(/\.md$/, "") }));
    // The stability policy goes with the migration guides.
    if (dir === "migration") pages.push({ source: "docs/STABILITY.md", slug: "stability" });

    for (const page of pages) {
      const text = readFileSync(join(root, page.source), "utf8").replace(/^\uFEFF/, "");
      const title = /^# (.+)$/m.exec(text)?.[1] ?? page.slug;
      write(
        `${dir}/${page.slug}.md`,
        `${escapeVue(rewriteLinks(text, { anchors, sourceDir: dirname(page.source) })).trim()}${editLink(page.source)}`,
      );
      guides[dir].push({
        link: `/${dir}/${page.slug}`,
        text: title
          .replace(/^Recipe: /, "")
          .replace(/^Migrating from /, "From ")
          .replace(/`/g, ""),
      });
    }
  }

  writeLlmsFiles();

  /** llms.txt (https://llmstxt.org): what AI assistants should know first, and where the rest is. */
  function writeLlmsFiles() {
    // Outside the site, a link needs its full address.
    const absolute = (markdown) => markdown.replace(/\]\(\/(?!\/)/g, `](${SITE_URL}/`);
    const read = (source) =>
      absolute(
        rewriteLinks(readFileSync(join(root, source), "utf8").replace(/^\uFEFF/, ""), { anchors, sourceDir: dirname(source) }),
      ).trim();
    const list = (pages) => pages.map(({ text, link }) => `- [${text}](${SITE_URL}${link})`).join("\n");
    const groups = [...new Set(FEATURE_PAGES.map((page) => page.group))];
    const featureLists = groups.map((group) => {
      const pages = FEATURE_PAGES.filter((page) => page.group === group);
      return `## ${group}\n\n${list(pages.map(({ slug, title }) => ({ text: title, link: `/features/${slug}` })))}`;
    });

    const intro = read("docs/LLMS.md");
    const index = [
      intro,
      `## Documentation\n\n- [All of it in one file](${SITE_URL}/llms-full.txt)\n${list([
        { text: "Tutorial", link: "/guide/tutorial" },
        { text: "Concepts", link: "/guide/concepts" },
        { text: "Production checklist", link: "/guide/production" },
        { text: "API reference: every export with its type", link: "/api/mutaflow" },
      ])}`,
      ...featureLists,
      `## Recipes\n\n${list(guides.recipes)}`,
      `## Migration\n\n${list(guides.migration)}`,
      `## Packages\n\n${list(PACKAGE_PAGES.map(({ slug, title }) => ({ text: title, link: `/packages/${slug}` })))}`,
    ];
    write("public/llms.txt", `${index.join("\n\n")}\n`);

    const sources = [
      FEATURES_FILE,
      "docs/CONCEPTS.md",
      ...guides.recipes.map(({ link }) => `docs${link}.md`),
      ...PACKAGE_PAGES.map((page) => page.source),
    ];
    write("public/llms-full.txt", `${[intro, ...sources.map(read)].join("\n\n---\n\n")}\n`);
  }

  const generated = {
    recipes: guides.recipes,
    migration: guides.migration,
    features: FEATURE_PAGES.map(({ group, slug, title }) => ({ group, link: `/features/${slug}`, text: title })),
    packages: PACKAGE_PAGES.map(({ slug, title }) => ({ link: `/packages/${slug}`, text: title })),
    api: API_PAGES.map(({ slug, title }) => ({ link: `/api/${slug}`, text: title })),
  };
  write(".vitepress/generated.json", `${JSON.stringify(generated, null, 2)}\n`);

  return { written, generated };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const out = join(dirname(fileURLToPath(import.meta.url)), "..");
  const { written } = syncDocs({ root: join(out, ".."), out });
  console.log(`sync: wrote ${written.length} pages`);
}
