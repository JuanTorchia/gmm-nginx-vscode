# Architecture

The extension follows the same client/server split as [gmm-haproxy-vscode](https://github.com/JuanTorchia/gmm-haproxy-vscode).

```
client/src/extension.ts        VS Code side: starts the server, commands, CertView hand-off
        │ (LSP over IPC)
server/src/server.ts           LSP wiring only
        ├─ documentPipeline.ts parse on change, debounced validation, oversized-file gating
        ├─ parser/             tokenizer (nginx's ngx_conf_read_token rules) → fault-tolerant AST
        ├─ catalog/            directive catalog, syntax → argument count, context resolution
        ├─ validation/         rules (one file each) composed by validator.ts
        ├─ ingress/            isolated YAML scanner, annotation providers and migration report
        ├─ completion/ hover/ symbols/ folding/ formatting/ codelens/
        └─ navigation/         path & glob resolution, include/upstream definitions, links
server/src/data/directives.json   generated from nginx.org (scripts/generate-catalog.cjs)
server/src/data/mozilla-tls.json  generated from the Mozilla TLS guideline (scripts/generate-tls-profiles.cjs)
server/src/data/ingress-nginx-annotations.json  generated from the final official annotation docs
```

## Parser

`Tokenizer` reproduces nginx's tokenizer: words split on whitespace, `;`, `{`, `}`; `#` starts a comment only at the beginning of a word; quotes group words; `${var}` keeps its braces. `parseNginx` builds `Directive` nodes (name, arguments, optional block, parent) with LSP ranges. It never throws: unbalanced braces, missing `;` and unterminated strings become parse errors and parsing continues. Blocks whose body is Lua (`*_by_lua_block`) are skipped verbatim.

## Catalog and contexts

Each catalog entry is one directive as documented by one module (`server` has four: http, upstream, stream upstream, mail). `parseSyntax` derives the accepted argument count from the documented syntax (`[optional]`, `a | b`, `...`).

`ContextResolver` maps a position to the docs' "Context:" vocabulary: family (`main`, `http`, `stream`, `mail`) plus names such as `server`, `location`, `if in location`. A block is a container only if some directive lists it as a context; any other block (`map`, `geo`, `types`, unknown modules) is opaque and not checked. Files without `http`/`events`/main-only directives are include fragments: their top level is unknown (no context errors) and their family is inferred from which one fits best.

## Validation rules

| Rule | File |
| --- | --- |
| Parse errors | `validation/rules/structureRule.ts` |
| Unknown / out of context / argument count / `{ }` misuse | `validation/rules/directiveRule.ts` |
| `proxy_pass` scheme and URI part (http only) | `validation/rules/proxyPassRule.ts` |
| Repeated directives, locations, upstreams and `listen` sockets (`duplicate-*`) | `validation/rules/duplicateRule.ts`, `data/unique-directives.json` |
| Locations nested where nginx rejects them | `validation/rules/nestedLocationRule.ts` |
| Undefined variables, zones and log formats (`unknown-variable`, `unknown-zone`, `unknown-log-format`) | `validation/rules/referenceRule.ts`, `validation/wholeConfig.ts` |
| Missing certificate files (information) | `validation/rules/missingCertificateRule.ts` |
| Mozilla TLS lint (`tls-*`, see [tls-lint.md](tls-lint.md)) | `validation/rules/tlsRule.ts`, `validation/tls/` |
| Certificate contents (`cert-*`, see [certificates.md](certificates.md)) | `validation/rules/certificateRule.ts`, `certificates/` |

`duplicateRule` only compares siblings, which nginx always reads into the same block, so it also works in include fragments. `referenceRule` needs every definition: `wholeConfig.ts` follows the includes and returns nothing when a file, a mask, a template or a third-party module may define a name out of sight.

`validation/suppression.ts` drops diagnostics silenced by `# gmm-lint-disable-line` / `# gmm-lint-disable-next-line` comments. Rules that have a safe fix put it in `Diagnostic.data`; `codeactions/quickFixProvider.ts` turns it into a quick fix.

Unknown-directive suggestions are computed only after `ContextResolver` filters catalog variants to the exact family and block. `catalog/directiveSuggestion.ts` then excludes third-party and NGINX Plus-only modules, directives newer than the resolved `nginx.version`, short tokens, candidates outside a length-based Damerau-Levenshtein threshold and tied best matches. Its fix range is the parser's directive-name token, never the full statement.

`nginxShape.ts` turns validation off for files that are not nginx at all (most statements are not nginx directives), because `conf.d/*.conf` also matches Apache, Dovecot or rspamd files.

## Formatter

`formatting/formatter.ts` computes an indentation level per line from the token stream and only rewrites leading/trailing whitespace. Lines inside multi-line strings and Lua blocks are frozen. The output always has the same lines and the same non-whitespace characters as the input.

## Kubernetes Ingress YAML

The language client also observes `yaml` and `helm`, but starts for them only when the document contains an ingress-nginx annotation or an `Ingress` selecting class `nginx`. `ingress/scanner.ts` splits multi-document YAML and recognizes only matching Ingress resources (plus `values*.yaml` ingress sections); other YAML has no diagnostics, hover, completion or code actions from this extension. It intentionally does not register a YAML grammar or replace the YAML language server.

The generated annotation catalog drives hover, completion, validation and the migration mapping. `ingress/report.ts` scans bounded workspace YAML on explicit command, overlays unsaved open documents, and returns Markdown to the client without executing `kubectl` or `ingress2gateway`.

## CertView

The server offers an `nginx.openInCertView` CodeLens for certificate directives whose file exists, with the expiry of served certificates, and a command link in the certificate hover (the client trusts only that command in server markdown). `certificates/` reads files through `navigation/workspaceFiles.ts`, which refuses paths outside the workspace unless `nginx.certificates.allowOutsideWorkspace` is on. The client removes those lenses when the `gmm.certview` extension is not installed, and the command calls `certview.openCertificate` with the file URI.
