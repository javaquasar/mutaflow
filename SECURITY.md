# Security Policy

## Supported Versions

Security fixes go into the latest minor release of `mutaflow`, `@mutaflow/devtools` and `@mutaflow/testkit`. While the packages are in 0.x, upgrade to the latest minor version to get them.

## Reporting a Vulnerability

Please report vulnerabilities privately through GitHub: **Security → Report a vulnerability** on [javaquasar/mutaflow](https://github.com/javaquasar/mutaflow/security/advisories/new). Do not open a public issue.

Include the affected package and version, what an attacker can do, and the smallest code that shows it. You will get an answer within a week. A fix is released as a patch version with a GitHub security advisory, and the reporter is credited unless they prefer otherwise.

## What Is Checked Before Every Release

The [Security workflow](.github/workflows/security.yml) runs on every pull request, on `main`, weekly, and before every release. A release is published only when it passes:

- **Security tests** ([tests/security.test.mjs](tests/security.test.mjs)): form field names cannot pollute prototypes, mutation actions validate input on the server, idempotency keys are isolated per scope and action, client trace context is validated, telemetry leaves out input and results, and the published packages contain only built code, docs and the license.
- **Dependency scan**: `npm audit` (moderate and above fails), `npm audit signatures`, and dependency review on pull requests.
- **CodeQL** with the `security-extended` queries: a finding of medium severity or above fails.

Packages are published from GitHub Actions with npm Trusted Publishing and provenance, so every version on npm links to the commit and workflow run that built it.
