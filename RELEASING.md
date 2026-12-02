# Release Checklist

## Release Standard

A Mutaflow release is considered ready only when:
- the public README reads like a landing page, not internal notes
- the main package README is npm-friendly and up to date
- examples reflect the documented API
- `CHANGELOG.md` clearly explains what shipped
- the CI workflow is green

## v0.2.0 Scope

`v0.2.0` covers the whole path of a mutation in a Next.js App Router app:
- `useFlowForm` and `formParser` for `<form action>` with typed field errors
- the Server Action failure protocol (`actionFailure`, `FlowActionError`)
- flow contracts shared by the server action and the client flow
- `useOptimisticFlow` over Server Component data
- typed resources (`defineResource`)
- event sinks for OpenTelemetry and Sentry

Breaking changes are listed under "Upgrading from 0.1" in [CHANGELOG.md](CHANGELOG.md).

## Before Publish

1. Run `npm install`
2. Run `npm run typecheck`
3. Run `npm run build`
4. Run `npm run test`
5. Review [README.md](README.md) and [packages/mutaflow/README.md](packages/mutaflow/README.md)
6. Review [CHANGELOG.md](CHANGELOG.md)
7. Confirm versions in:
   - [package.json](package.json)
   - [packages/mutaflow/package.json](packages/mutaflow/package.json)
   - [packages/devtools/package.json](packages/devtools/package.json)
   - [packages/testkit/package.json](packages/testkit/package.json)
8. Confirm `dist` output exists after build
9. Confirm GitHub URLs and npm metadata are correct
10. Pack the packages and build `examples/published-next-app` against the tarballs, as its README describes

## Publish Order

1. Publish `mutaflow`
2. Publish `@mutaflow/devtools`
3. Publish `@mutaflow/testkit`

Check `npm whoami` first. The account must own each package (`npm owner ls <package>`): npm answers `E404 Not Found` on publish, not 403, when it does not. `npm login` reuses the npmjs.com session open in the browser, so sign out there first to switch accounts.

`build` (and so `prepublishOnly`) removes `dist` first, so files from an older build of another branch cannot end up in a package.

Commands:

```powershell
npm publish --workspace mutaflow --access public
npm publish --workspace @mutaflow/devtools --access public
npm publish --workspace @mutaflow/testkit --access public
```

## After Publish

1. Create Git tag `v0.2.0`
2. Create GitHub release notes
3. Verify npm package pages
4. Verify install from a clean sample app
5. Run `npm install` in `examples/published-next-app` to point its lockfile at the published version, then commit it
6. Verify README images render correctly on GitHub and npm

## Discipline

- Use [VERSIONING.md](VERSIONING.md) for release version decisions.
- Do not publish undocumented exports.
- Do not publish untested package changes.
- Prefer small, explicit releases over large bundled drops.
