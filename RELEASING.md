# Release Checklist

## Release Standard

A Mutaflow release is considered ready only when:
- the public README reads like a landing page, not internal notes
- the main package README is npm-friendly and up to date
- examples reflect the documented API
- `CHANGELOG.md` clearly explains what shipped
- the CI workflow is green
- the Security workflow is green: security tests, the dependency vulnerability scan and CodeQL

## v0.8.0 Scope

`v0.8.0` is the last minor release before 1.0 (see [CHANGELOG.md](CHANGELOG.md) and [docs/ROADMAP.md](docs/ROADMAP.md)):
- `defineMutation` is stable
- the changes from the API review ([docs/API-REVIEW-1.0.md](docs/API-REVIEW-1.0.md)), with what 1.0 removes deprecated and listed in [Migrating to 1.0](docs/migration/to-1.0.md)
- Node.js 24 or later (`engines.node`)

All four packages move to 0.8.0: `devtools` and `testkit` because the peer range `^0.7.0` does not accept `mutaflow` 0.8, and `@mutaflow/eslint-plugin` so that its published version declares Node 24 too.

This is the first release with `actions/setup-node` v7, which no longer sets a placeholder `NODE_AUTH_TOKEN`. Publishing uses Trusted Publishing and does not need it; if the publish step fails on authentication, that is the place to look.

## Before Publish

1. Run `npm install`
2. Run `npm run typecheck`
3. Run `npm run build`
4. Run `npm run test`
5. Run `npm run test:security` and `npm run audit:deps`
6. Review [README.md](README.md) and [packages/mutaflow/README.md](packages/mutaflow/README.md)
7. Review [CHANGELOG.md](CHANGELOG.md)
8. Confirm versions in:
   - [package.json](package.json)
   - [packages/mutaflow/package.json](packages/mutaflow/package.json)
   - [packages/devtools/package.json](packages/devtools/package.json)
   - [packages/testkit/package.json](packages/testkit/package.json)
   - [packages/eslint-plugin/package.json](packages/eslint-plugin/package.json)
9. Confirm `dist` output exists after build
10. Confirm GitHub URLs and npm metadata are correct
11. Pack the packages and build `examples/published-next-app` against the tarballs, as its README describes

## Publish

Releases are published by GitHub Actions ([.github/workflows/release.yml](.github/workflows/release.yml)) through npm Trusted Publishing. There is no npm token: npm accepts GitHub's OIDC token from that workflow, and adds provenance, so each version on npm links to the commit and the workflow run that built it.

1. Bump the versions and update `CHANGELOG.md` in a pull request, and merge it.
2. Create the release from `main`, with a tag matching the `mutaflow` version:

   ```powershell
   gh release create v0.8.0 --target main --title "v0.8.0" --notes-file <notes.md>
   ```

3. The `Release` workflow first runs the `Security` workflow ([.github/workflows/security.yml](.github/workflows/security.yml)): the security tests ([tests/security.test.mjs](tests/security.test.mjs)), `npm audit` (moderate and above fails) with `npm audit signatures`, and CodeQL with the `security-extended` queries (a finding of medium severity or above fails, see [scripts/check-sarif.mjs](scripts/check-sarif.mjs)). Only when all of them pass does it check that the tag matches the version, run typecheck, build, tests and the security tests again, and publish `mutaflow`, `@mutaflow/devtools`, `@mutaflow/testkit` and `@mutaflow/eslint-plugin` in that order. A package whose version is already on npm is skipped, so bump only what changed.

A prerelease version such as `0.3.0-beta.1` is published under the `next` dist-tag, so `npm install mutaflow` keeps installing the stable version.

To check a release without publishing, run the workflow by hand (Actions → Release → Run workflow) with "dry-run" checked, or locally:

```powershell
npm run build
$env:DRY_RUN = "true"; node scripts/publish.mjs
```

### One-time setup

For each of `mutaflow`, `@mutaflow/devtools`, `@mutaflow/testkit` and `@mutaflow/eslint-plugin`, on npmjs.com as an owner of the package: Settings → Trusted Publisher → GitHub Actions, with

- Organization or user: `javaquasar`
- Repository: `mutaflow`
- Workflow filename: `release.yml`
- Environment name: `npm`

The account must own the package (`npm owner ls <package>`). The scoped packages belong to the `mutaflow` account. After the first release through the workflow, the package settings can also require two-factor authentication and disallow tokens, so only the workflow can publish.

In the repository settings, the `npm` environment can be limited to the `main` branch and tags, and can require a reviewer before the publish job runs.

### Publishing by hand

If the workflow cannot be used, publish from a clean `main` in this order. Check `npm whoami` first: npm answers `E404 Not Found` on publish, not 403, when the account does not own the package. `npm login` reuses the npmjs.com session open in the browser, so sign out there first to switch accounts.

`build` (and so `prepublishOnly`) removes `dist` first, so files from an older build of another branch cannot end up in a package.

```powershell
npm publish --workspace mutaflow --access public
npm publish --workspace @mutaflow/devtools --access public
npm publish --workspace @mutaflow/testkit --access public
npm publish --workspace @mutaflow/eslint-plugin --access public
```

## After Publish

1. Verify the npm package pages, including the provenance badge
2. Verify install from a clean sample app
3. Run `npm install` in `examples/published-next-app` to point its lockfile at the published version, then commit it
4. Verify README images render correctly on GitHub and npm

## Discipline

- Use [VERSIONING.md](VERSIONING.md) for release version decisions.
- Do not publish undocumented exports.
- Do not publish untested package changes.
- Prefer small, explicit releases over large bundled drops.
