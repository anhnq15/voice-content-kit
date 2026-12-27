# Contributing to Voice Content Kit

Thank you for your interest in contributing to **Voice Content Kit**!

## Code of Conduct

By participating in this project, you agree to abide by our [Code of Conduct](CODE_OF_CONDUCT.md).

## How to Contribute

1. **Fork** the repository and create a feature or fix branch from `main` (for example, `feat/your-feature` or `fix/your-bug`).
2. Keep changes focused and well-scoped.
3. Follow existing code conventions (ESM `.mjs`, Node.js `^22.19.0 || >=24.0.0`, no hardcoded secrets or machine-specific paths).
4. Update documentation whenever you change CLI commands, error codes, environment variables, or config keys (`tests/docs-reference.test.mjs` enforces parity between code and reference docs).
5. Run the test suite locally before opening a Pull Request:
   ```sh
   npm ci
   npm test
   ```
   CI splits the suite in two: `npm run test:fast` always runs, and `npm run test:render` runs only when code, templates, render tests, or dependencies change, one job per file. The legacy golden frame tests are skipped in CI, so run `npm test` locally after touching the renderers.
   If your change touches packaging, templates, or `runtime/`, also run:
   ```sh
   npm run test:pack
   ```
6. Open a **Pull Request** targeting `main` and fill out the PR template.

## Review and Merge Policy

- Direct pushes to `main` are restricted. All changes must go through a Pull Request.
- Pull Requests require passing CI checks and review approval from the repository maintainer (`@anhnq15`, defined in `.github/CODEOWNERS`) before merging.

## Third-Party Assets, Templates, and Licensing

- Original code in this repository is licensed under the [MIT License](LICENSE).
- Third-party templates and bundled fonts retain their upstream licenses and attributions (see [`templates/frame-library/NOTICE.md`](templates/frame-library/NOTICE.md) and [`runtime/legacy/NOTICE.md`](runtime/legacy/NOTICE.md)).
- When contributing a derivative template or third-party asset, you must include its upstream license and attribution notice.
- By submitting a Pull Request, you agree that your contributions will be licensed under the project's [MIT License](LICENSE).

## Reporting Bugs & Suggesting Features

- Use the [Bug Report](.github/ISSUE_TEMPLATE/bug_report.yml) or [Feature Request](.github/ISSUE_TEMPLATE/feature_request.yml) issue forms.
- Before posting logs or `stderr`, redact all tokens, API keys, private paths, and sensitive source content.
- For security vulnerabilities, **do not** open a public issue — follow [SECURITY.md](SECURITY.md) instead.
