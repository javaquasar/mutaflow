// The documentation site: every section of docs/FEATURES.md has a page, links work
// on the site, and the hand-written guide links only to pages that exist.
import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { FEATURE_PAGES, rewriteLinks, slugify, splitSections, syncDocs } from "../website/scripts/sync.mjs";

const root = resolve(".");

function generate() {
  const out = mkdtempSync(join(tmpdir(), "mutaflow-site-"));
  return { out, ...syncDocs({ root, out }), cleanup: () => rmSync(out, { recursive: true, force: true }) };
}

test("every section of docs/FEATURES.md is on a feature page", () => {
  const features = readFileSync(join(root, "docs/FEATURES.md"), "utf8");
  const titles = splitSections(features)
    .map((section) => section.title)
    .filter(Boolean);
  const placed = new Set(FEATURE_PAGES.flatMap((page) => page.sections));

  assert.deepEqual(
    titles.filter((title) => !placed.has(title)),
    [],
  );
  for (const title of ["Realtime: Other Users' Changes", "Fault Injection", "Multi-step Mutations (Sagas)", "Server Guards"]) {
    assert.ok(titles.includes(title), `${title} is in docs/FEATURES.md`);
  }
});

test("llms.txt starts with what an assistant needs, and links to every page of the site; llms-full.txt has all of it", () => {
  const site = generate();

  try {
    const index = readFileSync(join(site.out, "public/llms.txt"), "utf8");
    assert.match(index, /^# Mutaflow\n\n> /);
    const manifest = JSON.parse(readFileSync(join(site.out, ".vitepress/generated.json"), "utf8"));
    for (const { link } of [...manifest.features, ...manifest.recipes, ...manifest.migration, ...manifest.packages]) {
      assert.ok(index.includes(`](https://javaquasar.github.io/mutaflow${link})`), link);
    }

    const full = readFileSync(join(site.out, "public/llms-full.txt"), "utf8");
    for (const heading of ["## Offline Outbox", "# Mutaflow Concepts", "# Recipe: Payment", "# @mutaflow/testkit"]) {
      assert.ok(full.includes(`\n${heading}`), heading);
    }
    for (const text of [index, full]) {
      assert.ok(text.includes("defineMutation({"));
      assert.deepEqual(
        splitOutsideCode(text).filter((line) => /\]\((?!https:|#)/.test(line.replace(/`[^`]*`/g, ""))),
        [],
        "links work outside the site",
      );
    }
  } finally {
    site.cleanup();
  }
});

/** The lines of markdown that are not in a code block. */
function splitOutsideCode(markdown) {
  let fence = false;
  return markdown.split("\n").filter((line) => {
    if (/^(```|~~~)/.test(line)) fence = !fence;
    return !fence;
  });
}

test("the sync writes feature, package, API and concept pages, and a sidebar manifest", () => {
  const site = generate();

  try {
    for (const page of FEATURE_PAGES) {
      assert.ok(existsSync(join(site.out, "features", `${page.slug}.md`)), page.slug);
    }
    for (const name of [
      "packages/devtools.md",
      "packages/testkit.md",
      "packages/eslint-plugin.md",
      "api/mutaflow.md",
      "api/eslint-plugin.md",
      "guide/concepts.md",
    ]) {
      assert.ok(existsSync(join(site.out, name)), name);
    }

    const realtime = readFileSync(join(site.out, "features/realtime.md"), "utf8");
    assert.match(realtime, /^---\neditLink: false\n---\n\n# Realtime Invalidations/);
    assert.match(realtime, /createInvalidationHub/);
    assert.match(realtime, /generated from \[docs\/FEATURES\.md\]/);

    const manifest = JSON.parse(readFileSync(join(site.out, ".vitepress/generated.json"), "utf8"));
    assert.equal(manifest.features.length, FEATURE_PAGES.length);
    assert.deepEqual(
      manifest.packages.map((page) => page.link),
      ["/packages/devtools", "/packages/testkit", "/packages/eslint-plugin"],
    );
  } finally {
    site.cleanup();
  }
});

test("links: anchors of docs/FEATURES.md go to the page that has the heading, repository paths go to GitHub", () => {
  const anchors = new Map([["idempotent-retries", "/features/idempotency#idempotent-retries"]]);
  const text = [
    "See [retries](#idempotent-retries), [elsewhere](#nowhere), [docs](../../docs/CONCEPTS.md) and [site](https://example.com).",
    "And [from a recipe](../../docs/FEATURES.md#idempotent-retries).",
    "![shot](assets/a.svg)",
    "```md",
    "[not a link](#idempotent-retries)",
    "```",
  ].join("\n");

  const rewritten = rewriteLinks(text, { anchors, sourceDir: "packages/mutaflow" });

  assert.match(rewritten, /\[retries\]\(\/features\/idempotency#idempotent-retries\)/);
  assert.match(rewritten, /\[from a recipe\]\(\/features\/idempotency#idempotent-retries\)/);
  assert.match(rewritten, /\[elsewhere\]\(#nowhere\)/);
  assert.match(rewritten, /\[docs\]\(https:\/\/github\.com\/javaquasar\/mutaflow\/blob\/main\/docs\/CONCEPTS\.md\)/);
  assert.match(rewritten, /\[site\]\(https:\/\/example\.com\)/);
  assert.match(rewritten, /raw\.githubusercontent\.com\/javaquasar\/mutaflow\/main\/packages\/mutaflow\/assets\/a\.svg/);
  assert.match(rewritten, /\[not a link\]\(#idempotent-retries\)/, "code is left alone");
  assert.equal(slugify("Realtime: Other Users' Changes"), "realtime-other-users-changes");
  assert.equal(slugify("Mutaflow vs `next-safe-action`"), "mutaflow-vs-next-safe-action");
});

test("a section without a page fails the sync", () => {
  const fake = mkdtempSync(join(tmpdir(), "mutaflow-fake-"));

  try {
    for (const dir of ["packages/devtools", "packages/testkit", "packages/eslint-plugin", "docs", "api"]) {
      mkdirSync(join(fake, dir), { recursive: true });
    }
    cpSync(join(root, "api"), join(fake, "api"), { recursive: true });
    cpSync(join(root, "docs/CONCEPTS.md"), join(fake, "docs/CONCEPTS.md"));
    for (const name of ["devtools", "testkit", "eslint-plugin"]) {
      cpSync(join(root, `packages/${name}/README.md`), join(fake, `packages/${name}/README.md`));
    }
    const features = readFileSync(join(root, "docs/FEATURES.md"), "utf8");
    writeFileSync(join(fake, "docs/FEATURES.md"), `${features}\n## Brand New Feature\n\nText.\n`);

    assert.throws(() => syncDocs({ root: fake, out: join(fake, "site") }), /FEATURES\.md sections with no page: Brand New Feature/);
  } finally {
    rmSync(fake, { recursive: true, force: true });
  }
});

test("recipes, migration guides and the stability policy get pages", () => {
  const site = generate();

  try {
    const manifest = JSON.parse(readFileSync(join(site.out, ".vitepress/generated.json"), "utf8"));
    assert.deepEqual(
      manifest.recipes.map((page) => page.text),
      [
        "Autosave",
        "File Upload",
        "Form Libraries (react-hook-form, TanStack Form)",
        "Infinite List",
        "Payment",
        "One Change, Several Queries",
      ],
    );
    assert.deepEqual(
      manifest.migration.map((page) => page.text),
      ["From 0.8 to 1.0", "From next-safe-action", "From TanStack Query useMutation", "Stability and deprecation policy"],
    );
    for (const page of [...manifest.recipes, ...manifest.migration]) {
      assert.ok(existsSync(join(site.out, `${page.link.slice(1)}.md`)), page.link);
    }
    // Links to examples go to GitHub, where the files are.
    assert.match(
      readFileSync(join(site.out, "recipes/payment.md"), "utf8"),
      /\(https:\/\/github\.com\/javaquasar\/mutaflow\/blob\/main\/examples\/integrations\/src\/recipes\/payment\.ts\)/,
    );
  } finally {
    site.cleanup();
  }
});

test("the hand-written pages link only to pages that exist", () => {
  const site = generate();
  const broken = [];

  try {
    const handWritten = [
      "index.md",
      ...readdirSync(join(root, "website/guide"))
        .filter((name) => name.endsWith(".md") && name !== "concepts.md")
        .map((name) => `guide/${name}`),
    ];

    for (const page of handWritten) {
      const text = readFileSync(join(root, "website", page), "utf8");
      // Markdown links and frontmatter `link:` values to a page of the site.
      for (const [, , link] of text.matchAll(/(\]\(|link: )(\/[^)\s#]+)/g)) {
        const file = link.replace(/^\//, "");
        if (![join(site.out, `${file}.md`), join(root, "website", `${file}.md`)].some(existsSync)) broken.push(`${page} → ${link}`);
      }
    }
  } finally {
    site.cleanup();
  }

  assert.deepEqual(broken, []);
});
