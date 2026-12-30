# Changelog

All notable changes to this project will be documented in this file. The
format is based on [Keep a Changelog](https://keepachangelog.com/) and this
project adheres to semantic versioning.

## [Unreleased]

### Changed (December 2026)
- The SQL guard no longer parses queries, and `node-sql-parser` is gone: it has
  no SingleStore dialect, so it rejected valid queries (`:>` and `!:>` casts,
  `::$`, `TABLE(...)`, `WITHIN GROUP`, a column named `status`). A query must
  still be a single statement starting with `SELECT` or `WITH`, without a
  forbidden token.
- `REPLACE(...)` and `TRUNCATE(...)` are allowed as functions, as are names such
  as `start`, `USE INDEX` and `CHARACTER SET`; every `SELECT ... INTO` is
  rejected, not only `OUTFILE` and `DUMPFILE`.
- `WITH (...)` hints are rejected explicitly (the parser used to refuse them):
  the table hint `LEFT_JOIN` crashes the SingleStore node.
- Binary columns come back as text, or as a `0x...` literal when they don't
  hold text, instead of as an array of bytes.

### Added (December 2026)
- Queries the guard rejects are logged with the tool and the reason.

### Fixed (December 2026)
- `optimize_sql` returned zeros and no recommendations for every query: it
  passed the result row to the analyzer instead of the profile in it.
- Integers beyond 2^53 come back as strings instead of losing digits.
- `optimize_sql` reads numbers with thousands separators, so operators that take a
  second or more are reported, and no longer asks for an index on an intermediate
  result.
- `run_read_query` warns when several columns share a name: a row only holds the
  last one.
- An unknown session gets a 404 instead of a 400, so clients start a new one after
  a restart.
- Sessions that go unused for 24 hours are dropped.
- Stopping no longer hangs while a client has a stream open.
- The health check no longer counts towards the rate limit.

### Security (December 2026)
- The image no longer contains npm, installs Alpine's security updates when it is
  built, and has the fixed versions of the indirect dependencies (`cross-spawn`,
  `fast-uri`, `hono`, `@hono/node-server`, `ip-address`).
- A request with an invalid body is no longer written to the logs, which Express
  5.3 does by default.
- The guard reads comments and quotes the way SingleStore does. It used to skip
  `/*!50000 ... */` (which SingleStore executes), `--` without whitespace after
  it (not a comment), text after a carriage return (which ends a line comment),
  and a backslash before a closing backtick (not an escape).

### Removed (December 2026)
- The office Mac mini deployment, which is gone: the `tunnel` sidecar (Studio's
  `/proxy` over Cloudflare Access), `docker-compose.yml`, and their README
  sections and `.env.example` settings. The server runs on ECS Fargate
  (guestway-io/infrastructure `fargate/mcp/`) and connects to SingleStore
  directly over TLS.

### Added
- TLS knobs in [`src/config.ts`](src/config.ts) and [`src/db.ts`](src/db.ts):
  `SINGLESTORE_TLS`, `SINGLESTORE_TLS_SERVERNAME`,
  `SINGLESTORE_TLS_REJECT_UNAUTHORIZED`. The vendored CA bundle is only
  consulted when TLS is on. Disabling certificate verification logs a loud
  `WARN` at pool creation.

### Changed
- Build script now copies `src/ca/` into `build/ca/` so the vendored CA
  ships in the runtime image. Previously the build emitted only `.js`
  files and would have failed at runtime as soon as `SINGLESTORE_TLS=true`
  was set.

### Removed
- **Bearer-token authentication on the `/mcp` HTTP endpoint** and the
  associated `MCP_BEARER_TOKEN` env var. The HTTP transport is now
  unauthenticated; the server logs a loud `WARN` when bound to a
  non-loopback interface so it's visible in logs. Trust the network the
  server is on, or front it with something that does auth (mTLS proxy,
  Tailscale ACL, Cloudflare Access, etc.).
- `Authorization` from the CORS allow-headers list and from logger
  redaction paths.

## [0.1.0] - 2026-05-07

Forked from `madhukarkumar/singlestore-mcp-server` and rebranded to
`@guestway/singlestore-mcp-server`. This is effectively a rewrite.

### Added
- MCP **Streamable HTTP** transport (per current MCP spec) replacing the
  hand-rolled SSE endpoints (`/sse`, `/stream`, `/connect`, `/mcp-sse`).
- Bearer-token auth on the HTTP endpoint, with `timingSafeEqual` comparison.
- Strict CORS allowlist via `MCP_ALLOWED_ORIGINS` (no more `origin: '*'`).
- Optional `Host` header allowlist via `MCP_ALLOWED_HOSTS` for DNS-rebinding
  defense in depth.
- Per-IP rate limiting (`express-rate-limit`) and `helmet` on the HTTP path.
- Real read-only SQL guard backed by `node-sql-parser` (MariaDB dialect),
  with regex backstop for forbidden tokens.
- Vendored SingleStore CA bundle in `src/ca/singlestore-bundle.pem` and a
  `npm run update-ca` script for periodic refresh.
- Structured `pino` logging with secret redaction; all logs go to stderr
  (stdio MCP transport reserves stdout).
- Health endpoint `GET /healthz` and Docker `HEALTHCHECK`.
- Test suite (`node --test`) covering the SQL guard.
- `docker-compose.yml` with an MCP service and a documented (commented)
  TCP-over-WebSocket tunnel sidecar slot for `singlestore.guestway.io`.

### Changed
- `mysql.createConnection` -> `mysql.createPool` (5 connections by default,
  10s connect timeout, `multipleStatements: false`, TLS >= 1.2).
- Server identity is now `guestway-singlestore-mcp` v0.1.0.
- Single 1936-line `src/index.ts` split into `config`, `db`, `logger`,
  `server`, `http`, `sqlGuard`, `tools/*`, and `profile/analyzer`.
- TypeScript: `strict` + `noImplicitAny` + `noUncheckedIndexedAccess`.
- Dockerfile rewritten to Node 22 alpine, multi-stage, runs as `node`,
  `tini` as PID 1, drops hard-coded credential placeholders, uses
  `npm ci --omit=dev`.
- `generate_er_diagram` now derives all relationships from
  `information_schema.KEY_COLUMN_USAGE` instead of hardcoding
  `Documents`/`Document_Embeddings`/etc. from another project.

### Removed
- Tools `query_table`, `create_table`, `generate_synthetic_data`. The MCP
  surface is now read-only; DDL/DML are not exposed to the LLM.
- Hand-rolled SSE transport, the duplicated tool list inside `handleRequest`,
  and the per-message 16 KB chunking workaround.
- Runtime CA bundle download (`fetchCABundle()` from
  `https://portal.singlestore.com/...`). Now vendored.
- Smithery configuration and the Smithery badge from the README.
- `debug_headers.sh`, `test_sse_connection.sh`, `run_with_inspector.sh`,
  `MCP_INSPECTOR.md` - all band-aids for bugs we deleted.

### Security
- Resolves [GHSA-8r9q-7v3j-jr4g] (MCP SDK ReDoS) by upgrading to
  `@modelcontextprotocol/sdk@^1.29`.
- Resolves [GHSA-w48q-cv73-mx4w] (MCP SDK DNS rebinding default off).
- Resolves [GHSA-w7fw-mjwx-w883] / [GHSA-6rw7-vpxm-498p] (qs DoS) and the
  associated `path-to-regexp` issues by moving to `express@^5`.
- Removes the unauthenticated arbitrary-SQL endpoint that was previously
  bound to `0.0.0.0`.
- `npm audit` reports zero vulnerabilities at the time of the rewrite.
