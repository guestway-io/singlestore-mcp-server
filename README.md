# Guestway SingleStore MCP server

Read-only [Model Context Protocol](https://modelcontextprotocol.io) server
for SingleStore. Used at Guestway to let Claude Desktop (and any other MCP
client) explore our SingleStore database without giving it write access.

Forked from
[`madhukarkumar/singlestore-mcp-server`](https://github.com/madhukarkumar/singlestore-mcp-server)
in May 2026; the fork is essentially a rewrite (security hardening, dropped
write tools, Streamable HTTP transport, modular code, vendored CA bundle).
See [`CHANGELOG.md`](CHANGELOG.md) for the full diff.

## What it exposes

Five read-only tools, all annotated with `readOnlyHint: true`:

| Tool                   | Purpose                                                                  |
| ---------------------- | ------------------------------------------------------------------------ |
| `list_tables`          | List tables in the configured database.                                  |
| `describe_table`       | Schema, row count, 5-row sample. Identifier validated.                   |
| `run_read_query`       | Run a single SELECT (or pure-SELECT CTE). Capped at 1000 rows.           |
| `generate_er_diagram`  | Mermaid `erDiagram` derived from `information_schema`.                   |
| `optimize_sql`         | `PROFILE` a SELECT, return summary, bottlenecks, and recommendations.    |

`run_read_query` and `optimize_sql` only take a single statement that starts
with `SELECT` or `WITH`. Stacked statements, DDL, DML, `SET`,
`SELECT ... FOR UPDATE`, `SELECT ... INTO`, executable comments
(`/*! ... */`), and `WITH (...)` hints (`LEFT_JOIN` crashes the SingleStore
node) are all rejected. The guard doesn't parse the SQL, so
SingleStore's own syntax (`:>`, `::$`, ...) works; the read-only database user
is what really prevents writes. Each rejection is logged with its reason, not
the query, which can hold guests' data.

Binary columns come back as text, without their NUL padding, when they hold
text, else as a `0x...` literal. SingleStore does compare that padding, so match
a padded `BINARY(n)` column with `id = 'abc' :> BINARY(n)`.

## Guestway deployment

Guestway runs this image on ECS Fargate, one task per environment, defined in
[guestway-io/infrastructure](https://github.com/guestway-io/infrastructure)
`fargate/mcp/`. Agents reach it through Guestway's internal MCP portal behind
Cloudflare Access. The task connects straight to the SingleStore cluster in its
VPC over TLS, verifying the cluster's certificate with its private CA
(`SINGLESTORE_TLS_CA`), as a read-only user (`mcp`). The image is published with
the **Publish image to GHCR** workflow.

## Requirements

- Node.js 22.12+ (Docker image pins Node 26).
- A reachable SingleStore (MySQL protocol) endpoint, set in `SINGLESTORE_HOST`.
- A SingleStore user with **read-only** privileges. Do not point this
  server at a user that can write or DDL.

## Configuration

Copy `.env.example` to `.env` and edit.

**SingleStore connection:**

| Var                       | Description                                                            |
| ------------------------- | ---------------------------------------------------------------------- |
| `SINGLESTORE_HOST`        | The cluster's host.                                                    |
| `SINGLESTORE_PORT`        | Defaults to `3306`.                                                    |
| `SINGLESTORE_USER`        | A read-only role.                                                      |
| `SINGLESTORE_PASSWORD`    | Password.                                                              |
| `SINGLESTORE_DATABASE`    | Database name.                                                         |

**SingleStore TLS (optional; off by default):**

| Var                                   | Default | Notes                                                                                  |
| ------------------------------------- | ------- | -------------------------------------------------------------------------------------- |
| `SINGLESTORE_TLS`                     | `false` | Flip on if your cluster's MySQL port speaks TLS.                                       |
| `SINGLESTORE_TLS_CA`                  | _unset_ | PEM of the CA(s) to trust instead of the vendored bundle (a self-hosted cluster).      |
| `SINGLESTORE_TLS_SERVERNAME`          | _unset_ | SNI override so mysql2 verifies the cert against the cluster name, not the dialled host. |
| `SINGLESTORE_TLS_REJECT_UNAUTHORIZED` | `true`  | Last-resort escape hatch for self-signed clusters. Logs a loud `WARN` when set false.  |

**HTTP transport (opt-in; stdio always works for local Claude Desktop):**

| Var                      | Default       | Notes                                                                             |
| ------------------------ | ------------- | --------------------------------------------------------------------------------- |
| `MCP_HTTP_ENABLED`       | `false`       | Set to `true` for remote clients.                                                 |
| `MCP_HTTP_HOST`          | `127.0.0.1`   | Bind address. Set to `0.0.0.0` for LAN access. Logs a loud WARN if non-loopback.  |
| `MCP_HTTP_PORT`          | `8081`        |                                                                                   |
| `MCP_ALLOWED_ORIGINS`    | _unset_       | Comma-separated CORS allowlist. Empty = deny all browser origins.                 |
| `MCP_ALLOWED_HOSTS`      | _unset_       | Comma-separated `Host`-header allowlist (DNS-rebinding defense).                  |
| `MCP_RATE_LIMIT_PER_MIN` | `120`         | Per-IP requests per minute against `/mcp`.                                        |
| `MCP_BODY_LIMIT`         | `256kb`       | Max request body.                                                                 |
| `LOG_LEVEL`              | `info`        | `pino` levels.                                                                    |

> The HTTP endpoint is **unauthenticated**. Anyone able to reach
> `MCP_HTTP_HOST:MCP_HTTP_PORT` can run the read-only tools. Run only on a
> trusted network, or behind something that authenticates (Guestway's runs
> behind Cloudflare Access).

## Local development

```bash
npm install
npm run build
npm test                   # runs SQL guard tests
SINGLESTORE_HOST=... SINGLESTORE_USER=... SINGLESTORE_PASSWORD=... \
SINGLESTORE_DATABASE=... npm start
```

`npm run inspect` launches `@modelcontextprotocol/inspector` against the
stdio binary for interactive testing.

## Docker

```bash
cp .env.example .env
# edit .env

docker build -t singlestore-mcp-server .
docker run --rm --env-file .env -p 8081:8081 singlestore-mcp-server
```

Health: `curl http://<host>:8081/healthz`.

The published Streamable HTTP endpoint is `POST /mcp`.

## Wiring Claude Desktop

Use [`mcp-remote`](https://www.npmjs.com/package/mcp-remote) on the laptop
to bridge stdio to a remote HTTP endpoint.

```json
{
  "mcpServers": {
    "guestway-singlestore": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "http://<host>:8081/mcp"
      ]
    }
  }
}
```

For purely local stdio use (no remote server), point `command` at
`node build/index.js` and provide `SINGLESTORE_*` in `env`.

## CA bundle

The SingleStore CA bundle is vendored at
[`src/ca/singlestore-bundle.pem`](src/ca/singlestore-bundle.pem) and loaded
at startup. To refresh it:

```bash
npm run update-ca
git diff src/ca/singlestore-bundle.pem
git add src/ca/singlestore-bundle.pem
```

## Security notes

- **Read-only by design.** `query_table`, `create_table`, and
  `generate_synthetic_data` from the upstream fork have been removed. If
  you ever need them back, they need a separate `MCP_ALLOW_WRITES` flag,
  a separate connection pool with elevated privileges, and a different
  `name` so callers can tell which surface they're talking to.
- **The HTTP transport is unauthenticated and rate-limited.** The default
  bind is loopback. Binding to a non-loopback host (e.g. `0.0.0.0` for LAN
  access) emits a loud `WARN` at startup. Only run this on a network you
  trust, or behind something that authenticates.
- **Defense in depth at the database.** This MCP must connect with a role
  that has only `SELECT` (and optionally `PROCESS` for `optimize_sql`).
  Do not rely on the application layer for safety.
- **Logs are stderr-only**, JSON-structured (`pino`), with `password`,
  `token`, and `Cookie` fields redacted automatically.

## License

MIT. See [`LICENSE`](LICENSE).
