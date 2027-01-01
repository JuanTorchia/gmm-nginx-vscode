# Development

## Setup

```bash
npm ci
npm ci --prefix client
npm ci --prefix server
npm run build        # esbuild bundles: client/out/extension.js, server/out/server.js
```

Press F5 in VS Code with the repository open, or package with `npm run package`.

## Checks

| Command | What it does |
| --- | --- |
| `npm run lint` | ESLint (typed rules + security plugin) and `@types/vscode` floor check |
| `npm run compile` | `tsc -b` type check of client and server |
| `npm run test:unit` | Jest: parser, catalog, every rule, providers, formatter safety, real-world configs |
| `npm run test:integration` | VS Code integration tests (`xvfb-run -a` on Linux) |
| `npm run corpus:check` | Fetch 139 checksum-pinned nginx/YAML files and run the bundled LSP over all of them, including startup and large-file budgets |
| `npm run diagnostics:validate` | Runs `nginx -t` over `test/helpers/structure-cases.cjs` and fails when its verdict differs from the duplicate, nesting, `proxy_pass` and reference diagnostics (Docker) |
| `npm run refactor:validate` | Applies rename, extract, inline and format edits and compares `nginx -t` and responses before and after (Docker) |
| `npm run package:check` | Inspects the VSIX against an allowlist and size ceiling |
| `npm run ingress:check` | Rebuilds the pinned final ingress-nginx annotation catalog and mapping and fails on drift |

## Test fixtures

`test/fixtures` holds real-world configs (Debian defaults, Certbot, PHP-FPM, Docker image, stream, mail, OpenResty, a kitchen sink). Every one of them passes `nginx -t` on nginx 1.31 and must stay free of diagnostics (`test/validator/realConfigs.test.ts`). When you add a rule, add a fixture that exercises the valid side of it too. The TLS lint is off in that test (the Debian defaults still enable TLSv1); `test/fixtures/mozilla` holds generator output that must stay clean with it on.

`test/corpus/sources.json` pins four public repositories and their licenses. `npm run corpus:fetch` downloads 139 selected nginx configs, ingress manifests and Gateway API examples into the ignored `test/corpus/files` directory; `npm run corpus:test` opens every file through the bundled LSP and enforces sub-second startup and 5,001-line diagnostic budgets. Update a revision deliberately and review the resulting diagnostics instead of following a moving branch in CI.

## Directive catalog

`server/src/data/directives.json` is generated, never edited by hand:

```bash
npm run catalog:generate                 # fetch nginx.org and rewrite the catalog
npm run catalog:generate -- --cache dir  # keep downloaded pages for repeated runs
npm run catalog:check                    # fail if nginx.org documents something new
```

`npm run source-arity:generate` reads the nginx source and writes the argument counts the tests compare with the catalog, and `server/src/data/unique-directives.json`, the directives nginx accepts once per block.

The `Directive catalog drift` workflow runs `catalog:check` weekly, together with `tls:check` for the Mozilla TLS profiles (`server/src/data/mozilla-tls.json`, see [tls-lint.md](tls-lint.md)).

## ingress-nginx catalog

`npm run ingress:generate` fetches the annotation table from the pinned final controller release (`controller-v1.15.1`) and rewrites both `server/src/data/ingress-nginx-annotations.json` and [ingress-nginx-migration.md](ingress-nginx-migration.md). Every catalog entry must include mappings for Gateway API, Traefik and F5 NGINX Ingress. Keep uncertain or implementation-specific conversions marked `approximate` and reserve `exact` for behavior covered by the target API without controller-specific assumptions.

## Screenshots

```bash
CERTVIEW_PATH=../certificate-viewer-open-vscode npm run demo:capture   # needs xvfb-run and ImageMagick
npm run demo:gifs
```

`demo:capture` copies `docs/demo` to `<tmp>/demo` (so no local path appears in the images), opens it in a throwaway VS Code profile and saves frames to `docs/images/frames` (ignored by git); `demo:gifs` crops them into the README images and `docs/images/demo.gif`.
