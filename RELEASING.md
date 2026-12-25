# Release Checklist

## Release Standard

A Mutaflow release is considered ready only when:
- the public README reads like a landing page, not internal notes
- the main package README is npm-friendly and up to date
- examples reflect the documented API
- `CHANGELOG.md` clearly explains what shipped
- the CI workflow is green
- the Security workflow is green: security tests, the dependency vulnerability scan and CodeQL

## v1.0.0 Scope

`v1.0.0` is the first stable release (see [CHANGELOG.md](CHANGELOG.md) and [docs/ROADMAP.md](docs/ROADMAP.md)): the stable APIs and `PROTOCOL_VERSION` 1 are frozen under [docs/STABILITY.md](docs/STABILITY.md). Since 1.0.0-rc.12: `createActionClient` is marked experimental, `mutaflow/saga` takes a `scope` so one user's mutation id cannot return another user's saga result, saga failures carry the mutation's typed codes, and a `mutaflow/realtime` stream that dropped before its first message no longer misses what was published meanwhile.

All four packages move to 1.0.0, and `devtools` and `testkit` require `mutaflow` `^1.0.0`. The version has no hyphen, so the workflow publishes it under the `latest` dist-tag, and `npm install mutaflow` installs it. Create the GitHub release without `--prerelease`, so it is shown as the latest release.

After it is on npm, move `examples/published-next-app` to `^1.0.0` (package.json, the lockfile and its README): its CI job installs from npm, so it cannot move before.

## Before Publish

1. Run `npm install`
2. Run `npm run typecheck`
3. Run `npm run build`
4. Run `npm run test`
5. Run `npm run test:security` and `npm run audit:deps`
6. Review [README.md](README.md) and [packages/mutaflow/README.md](packages/mutaflow/README.md): both stay short, the details are in [docs/FEATURES.md](docs/FEATURES.md)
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
12. Run `npm run wire:fixtures` and commit `tests/fixtures/wire/<version>.json`: what this version writes, which every later version must read. Publishing fails without it.
13. In `website/`, run `npm run build` and `npm run check:links:external`: links to the repository on `main` and to other sites still work.

## Publish

Releases are published by GitHub Actions ([.github/workflows/release.yml](.github/workflows/release.yml)) through npm Trusted Publishing. There is no npm token: npm accepts GitHub's OIDC token from that workflow, and adds provenance, so each version on npm links to the commit and the workflow run that built it.

1. Bump the versions and update `CHANGELOG.md` in a pull request, and merge it.
2. Create the release from `main`, with a tag matching the `mutaflow` version:

   ```powershell
   gh release create v1.0.0 --target main --title "v1.0.0" --notes-file <notes.md>
   ```

3. The `Release` workflow first runs the `Security` workflow ([.github/workflows/security.yml](.github/workflows/security.yml)): the security tests ([tests/security.test.mjs](tests/security.test.mjs)), `npm audit` (moderate and above fails) with `npm audit signatures`, and CodeQL with the `security-extended` queries (a finding of medium severity or above fails, see [scripts/check-sarif.mjs](scripts/check-sarif.mjs)). Only when all of them pass does it check that the tag matches the version, run typecheck, build, tests and the security tests again, and publish `mutaflow`, `@mutaflow/devtools`, `@mutaflow/testkit` and `@mutaflow/eslint-plugin` in that order. A package whose version is already on npm is skipped. The four packages share one version, which [scripts/check-packages.mjs](scripts/check-packages.mjs) enforces in CI, so a release moves all of them, even those that did not change.

A prerelease version such as `1.1.0-rc.0` is published under the `next` dist-tag, so `npm install mutaflow` keeps installing the stable version. Create its GitHub release with `--prerelease`.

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
2. Verify install from a clean sample app: follow the Quick Start of the README in a new `create-next-app`, word for word
3. Run `npm install mutaflow@latest @mutaflow/devtools@latest` in `examples/published-next-app` to move it to the published version, then commit it: new users start from it with `create-next-app -e`
4. Verify README images render correctly on GitHub and npm

## Discipline

- Use [VERSIONING.md](VERSIONING.md) for release version decisions.
- Do not publish undocumented exports.
- Do not publish untested package changes.
- Prefer small, explicit releases over large bundled drops.
