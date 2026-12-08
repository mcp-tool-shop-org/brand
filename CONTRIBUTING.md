# Contributing to `@mcptoolshop/brand`

Contributions are welcome! This repository is the centralized brand asset registry and CLI for `mcp-tool-shop-org`.

## Development Setup

Requirements: Node.js `>=20` (CI runs Node 22 and 24).

```bash
npm ci
npm run typecheck
npm run build
npm test
```

## Working with Brand Assets

- **Primary logos:** `logos/<slug>/readme.<ext>` (`.png`, `.jpg`, `.jpeg`, `.svg`, `.webp`).
- **Galleries & 3D models:** Use `brand add-gallery` or `brand add-model` rather than editing `manifest.json` by hand.
- **Manifest integrity:** Any change under `logos/` must keep `manifest.json` in sync:
  ```bash
  node dist/cli.js manifest
  node dist/cli.js manifest --check --logos logos --output manifest.json
  ```
- **Documentation site (`site/`):**
  ```bash
  npm ci --prefix site
  npm run build --prefix site
  ```

## Pull Request Checklist

1. Run `npm run typecheck`, `npm run build`, and `npm test` with all tests passing.
2. Verify `node dist/cli.js manifest --check --logos logos --output manifest.json` passes if any file under `logos/` changed.
3. Run `npm audit --audit-level=high` (`0` uncovered high/critical advisories).
4. Keep changes focused and free of secrets, tokens, or local machine paths.

## Security & Support

- Please report security vulnerabilities privately via [GitHub Security Advisories](https://github.com/mcp-tool-shop-org/brand/security/advisories/new) — see [SECURITY.md](SECURITY.md) for response SLAs and supported versions.
- For bugs or feature requests, open a [GitHub Issue](https://github.com/mcp-tool-shop-org/brand/issues).
