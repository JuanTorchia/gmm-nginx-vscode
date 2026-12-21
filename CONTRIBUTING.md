# Contributing

Thanks for helping improve NGINX Config.

## Before opening an issue

- Search existing [issues](https://github.com/JuanTorchia/gmm-nginx-vscode/issues) and [discussions](https://github.com/JuanTorchia/gmm-nginx-vscode/discussions).
- Use Discussions for setup and nginx configuration questions.
- Bug reports should include the extension, VS Code, operating-system and nginx versions plus the smallest sanitized configuration that reproduces the problem.
- Follow [SECURITY.md](SECURITY.md) for private vulnerability reports. Never attach private keys or production configuration.

## Development

Use Node.js 24, then install all three locked workspaces:

```bash
npm ci
npm ci --legacy-peer-deps --prefix client
npm ci --legacy-peer-deps --prefix server
npm run lint
npm run compile
npm run test:unit
xvfb-run -a npm run test:integration
```

Add focused tests for behavioral changes, update `CHANGELOG.md`, and keep public documentation in English. Use imperative Conventional Commit messages such as `docs: clarify certificate setup`.

See [docs/development.md](docs/development.md) for the architecture, generated catalogs and real-world corpus workflow.

Stable releases follow the evidence and cadence requirements in [docs/release.md](docs/release.md). A merged contribution remains on `main` and under `Unreleased` until a scheduled stable release.
