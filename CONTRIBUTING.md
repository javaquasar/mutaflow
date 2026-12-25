# Contributing

Thanks for your interest in contributing to Mutaflow.

## Local Setup

Node.js 24 (`.nvmrc`; with nvm, `nvm use`). The packages support Node 22.12 and later, and CI runs the tests on 22.12, 24 and 26. Tests that need the Web Locks API (`navigator.locks`), which Node has since 24.5, import `tests/helpers/web-locks.mjs`: it stands in on older versions.

```powershell
npm install
npm run typecheck
npm run build
```

## Repository Structure

- `packages/mutaflow`, `packages/devtools`, `packages/testkit`: the published packages
- `api`: reports of their public API (generated)
- `mutaflow`: product notes and planning docs
- `examples/basic`: small usage example

## Checks

```powershell
npm test               # build, runtime and node:test suites
npm run typecheck      # packages and type-level tests
npm run test:security  # the security tests that gate releases
npm run api:check      # the public API matches api/
npm run format:check   # Prettier (npm run format fixes it)
npm run lint           # ESLint
npm run check:docs     # every name the docs import from mutaflow is exported
npm run check:examples # every ts/tsx example of the docs type-checks (```ts nocheck to opt out)
npm run check:packages # the tarballs install, import and type-check as users get them
```

The property tests (`tests/properties.test.mjs`) run 200 random cases per promise. A failure prints its seed; repeat it with `PROPERTY_SEED=<seed> PROPERTY_RUNS=1`, or look harder with `PROPERTY_RUNS=5000`.

More checks run apart from `npm test`:

```sh
npx playwright install chromium firefox webkit  # once
npm run test:browser   # the outbox, tabs and polling in Chromium, Firefox and WebKit (tests/browser)
npm run check:bundlers # an app built with Vite and webpack, run in Chromium
npm run check:edge     # the server entry points in workerd and the Edge Runtime
npm run bench          # costs against scripts/bench-budget.json (`-- --update` after a deliberate change)
npm run test:mutation  # Stryker mutates the core and runs the tests; report in reports/mutation (slow, weekly in CI)
npm run wire:fixtures  # before a release: what this version writes, for later versions to read (tests/fixtures/wire)
```

`tests/wire-compat.test.mjs` reads every fixture in `tests/fixtures/wire` with the current code. If a change breaks one, the format changed: keep reading the old one, or say so in the CHANGELOG as a breaking change. Never regenerate an old version's fixture.

The documentation site (`website/`) has its own checks, after `npm run build` there:

```sh
npm run check:links           # links to pages and #headings, and images, of the built site
npm run test:demo             # the live demo, axe on every page, and every page at the width of a phone
npm run check:links:external  # before a release: every link to another site (slow, needs the network)
```

CI runs all of them on every pull request, and publishing runs `api:check`, `check:docs`, `check:packages` and `check:examples` again (`scripts/check-release.mjs`), so a release cannot go out with docs that name a missing export or a package that does not install.

The code was reformatted with Prettier in one commit. To keep `git blame` pointing at real changes, run once:

```powershell
git config blame.ignoreRevsFile .git-blame-ignore-revs
```

- `npm run test:redis` runs the Redis store against a real server when `REDIS_URL` is set (`docker run -d -p 6379:6379 redis:8-alpine`), and against a simulated one otherwise.
- A change to the public API fails `api:check`. If it is intended, run `npm run api:update` and commit `api/` with the change; reviewers read the diff there.

## Guidelines

- Keep the API explicit and predictable.
- Prefer small, composable primitives over magic.
- Avoid expanding scope into validation, auth middleware, or a full client cache.
- Update docs when the public API changes.

## Pull Requests

Please include:
- a short description of the change
- the reasoning behind the API change, if any
- documentation updates for public behavior
- a note about follow-up work if the feature is partial

## Release Philosophy

Mutaflow is still early.
Favor clarity of direction over breadth of features.
