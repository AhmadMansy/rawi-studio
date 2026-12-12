# Security policy

Rawi Studio stores provider API keys, serves a local HTTP API and MCP server, runs a local Python
model server and downloads model files, so security reports are welcome.

## Reporting a vulnerability

Please **do not open a public issue**. Use GitHub's private reporting:
<https://github.com/AhmadMansy/rawi-studio/security/advisories/new>

Include the version (Settings → Updates), your operating system, and steps to reproduce. You can
expect an acknowledgment within a few days. Fixes ship in the next release, and reporters are
credited unless they prefer not to be.

## Scope

In scope:

- The local API, CLI and MCP server (token, Host and Origin checks, per-call and per-day limits).
- API key handling: keychain storage, rotation, and anything that could log or return a key.
- Downloads: local models, the rawi-ensemble tashkeel model, the Quran text and local-app installers
  (hash checks, path traversal, what gets executed).
- The local model server (loopback binding, token, process lifetime).
- Webhooks (signing, payload contents) and the crowd publish/pull flow.

Out of scope:

- Vulnerabilities in a voice provider's own service or in third-party libraries (report those
  upstream), unless Rawi's configuration makes them exploitable.
- Misuse of synthetic speech. Report abuse of project spaces through the Code of Conduct.

## Supported versions

Only the latest release receives fixes while the project is below 1.0.
