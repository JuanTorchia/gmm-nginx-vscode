# Support

## Bugs

Open a bug report with:

- Extension version.
- VS Code version.
- Operating system.
- nginx version (`nginx -v`), when relevant.
- A minimal sanitized nginx config snippet.
- Expected behavior and actual behavior.

Use the bug template: <https://github.com/JuanTorchia/gmm-nginx-vscode/issues/new/choose>

## Feature Requests

Open a feature request when the change would reduce mistakes while editing nginx configs. Good requests explain the production risk, or workflow involved.

## Directive Data Updates

The directive catalog is generated from the official documentation at <https://nginx.org/en/docs/dirindex.html> with `npm run catalog:generate`. If a directive is missing or wrong, check whether nginx.org already documents it; if so, regenerating the catalog fixes it. Third-party module directives are handled by the `nginx.validate.ignoredDirectives` setting.

## Security Issues

Do not open public issues for vulnerabilities. See [SECURITY.md](SECURITY.md).
