# Release policy

Publishing is tag-driven. Improvements accumulate on [`main`](https://github.com/JuanTorchia/gmm-nginx-vscode/commits/main) and remain under [`Unreleased`](../CHANGELOG.md#unreleased) until a stable release is prepared. Merging a change does not publish it.

## Stable cadence

- Publish at most one stable version per week, on Monday.
- Before tagging, require successful [CI](../.github/workflows/ci.yml), [CodeQL](../.github/workflows/codeql.yml), and a manually triggered [Directive catalog drift](../.github/workflows/catalog-drift.yml) run for the commit that will be tagged.
- Only a fix for a disclosed CVE or a critical crash that prevents normal use may bypass the cadence. Record the reason, affected versions, completed checks, and any omitted checks in `CHANGELOG.md` and the GitHub release notes.
- No pre-release channel is currently configured, and the stable workflows publish only tagged stable versions. If a pre-release channel is added, its public registry locations and promotion criteria will be documented here and in the README before it is used.

The [CI workflow](../.github/workflows/ci.yml) runs on pull requests and pushes to `main` across Linux, Windows, and macOS. It installs locked dependencies, lints, type-checks, verifies generated documentation, audits all three npm manifests, runs unit tests, builds, packages, and inspects the VSIX. Linux also exercises the pinned real-world corpus, validates proxy conversions, and runs integration tests on the current and minimum supported VS Code versions.

[CodeQL](../.github/workflows/codeql.yml) analyzes JavaScript and TypeScript on pull requests, pushes to `main`, and a weekly schedule. [Dependency review](../.github/workflows/dependency-review.yml) checks dependency changes in pull requests. The weekly and manually runnable [drift workflow](../.github/workflows/catalog-drift.yml) compares the directive catalog, source argument counts, variables, TLS profiles, nginx security advisories, ingress-nginx annotations, and Gateway API catalog with their upstream sources. Their public results provide inspectable evidence for each candidate.

The [GitHub releases page](https://github.com/JuanTorchia/gmm-nginx-vscode/releases) is the public stable history. Contributors follow [CONTRIBUTING.md](../CONTRIBUTING.md), and vulnerability reports follow [SECURITY.md](../SECURITY.md).

## Reproduce the checks

Use Node.js 24 and the committed lockfiles:

```bash
npm ci
npm ci --legacy-peer-deps --prefix client
npm ci --legacy-peer-deps --prefix server
npm run lint
npm run compile
npm run docs:check
npm audit --audit-level=high
npm audit --audit-level=high --prefix client
npm audit --audit-level=high --prefix server
npm run test:unit
npm run corpus:check
npm run converter:validate
npm run refactor:validate
npm run build
xvfb-run -a npm run test:integration
npx vsce package --no-dependencies
npm run package:check
```

With network access, reproduce every upstream drift check with:

```bash
npm run catalog:check
npm run source-arity:check
npm run variables:check
npm run tls:check
npm run advisories:check
npm run ingress:check
npm run gateway:check
```

CI adds its operating-system matrix and minimum VS Code run around these commands. Before a stable release, trigger the drift workflow on `main` and retain its public run URL:

```bash
gh workflow run catalog-drift.yml --ref main
gh run list --workflow catalog-drift.yml --branch main --limit 1
```

## Stable release procedure

1. Confirm it is Monday and no stable version has been published that week. For an emergency exception, prepare the required public record before continuing.
2. Move the relevant `Unreleased` notes in `CHANGELOG.md` under the new version and bump `version` in `package.json`. Keep the tag and manifest version identical.
3. Merge the release preparation to `main` only after its pull request checks pass.
4. Confirm CI and CodeQL succeeded for the exact `main` commit to tag. Trigger Directive catalog drift on that commit and confirm every check passed.
5. Push the `vX.Y.Z` tag for that commit. Do not publish from a local machine.

`publish.yml` publishes to the VS Code Marketplace with `vsce --azure-credential` using Microsoft Entra OIDC, then creates the GitHub release from that version's changelog section. `publish-openvsx.yml` publishes the tagged version to Open VSX with trusted publishing. The workflows rebuild, test, package, and inspect the extension before their publishing steps.

## One-time setup before the first release

- **Marketplace**: in the repository, create the `marketplace` environment with variables `AZURE_CLIENT_ID` and `AZURE_TENANT_ID`, and add a federated credential for `repo:JuanTorchia/gmm-nginx-vscode:environment:marketplace` to the Entra app that has publish rights on the `gmm` publisher (same app as gmm-haproxy-vscode). Run the `Check Marketplace authentication` workflow (manual) to verify it.
- **Open VSX**: register this repository as a trusted publisher for the `gmm` namespace on open-vsx.org.
- **Repository**: make it public (CodeQL and dependency review only run on public repositories; the README images are served from GitHub).
