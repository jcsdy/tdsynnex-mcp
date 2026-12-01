# TD SYNNEX StreamOne Ion MCP Server

[![CI](https://github.com/jcsdy/tdsynnex-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/jcsdy/tdsynnex-mcp/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-24-brightgreen.svg)](https://nodejs.org/)

**Give your AI assistant direct access to TD SYNNEX StreamOne® Ion.** Look up customers, browse the catalog and pricing, review subscriptions and orders, and run billing reports through natural language.

This is a [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) server that connects Claude (or any MCP-compatible client) to the [StreamOne Ion v3 API](https://www.tdsynnex.com/ion/v3api/). It runs in Docker and is designed to be published with **Cloudflare Tunnel** behind **Cloudflare Access** (SSO), with a bearer token option for deployments that don't use Access.

> **Read-only by default.** Out of the box, the server exposes only the 27 tools that read data. Set `READ_ONLY=false` to enable the 18 tools that create orders, change customers, delete carts, and so on.

## Table of Contents

- [Quick Start](#quick-start)
- [Prerequisites](#prerequisites)
- [Configuration (.env)](#configuration-env)
- [Docker Compose](#docker-compose)
- [Securing the Server](#securing-the-server)
- [Connecting MCP Clients](#connecting-mcp-clients)
- [Tools](#tools)
- [How Ion Tokens Are Handled](#how-ion-tokens-are-handled)
- [Development](#development)
- [Troubleshooting](#troubleshooting)

---

## Quick Start

No clone or build needed: the image is published to GitHub Container Registry.

```bash
# 1. Get the compose file and the .env template
mkdir tdsynnex-mcp && cd tdsynnex-mcp
curl -fsSLO https://raw.githubusercontent.com/jcsdy/tdsynnex-mcp/main/docker-compose.yml
curl -fsSL https://raw.githubusercontent.com/jcsdy/tdsynnex-mcp/main/.env.example -o .env

# 2. Configure
nano .env        # set ION_REFRESH_TOKEN, ION_ACCOUNT_ID, and an auth method (see below)

# 3. Start
docker compose up -d

# 4. Check it's running
curl http://127.0.0.1:8080/healthz
docker compose logs -f tdsynnex-mcp
```

The MCP endpoint is `http://<host>:8080/mcp`. To publish it with Cloudflare Tunnel, see [Securing the Server](#securing-the-server).

---

## Prerequisites

- **Docker** with the Compose plugin (`docker compose version` should work)
- A **StreamOne Ion reseller account** with API access:
  - an API **refresh token**, generated in the StreamOne Ion portal under API settings
  - your reseller **account ID**
- One of:
  - a **Cloudflare** account with a domain, for Cloudflare Tunnel + Access (recommended), or
  - a **bearer token** you generate yourself (`openssl rand -hex 32`)
- Node.js 24 only if you want to build or run without Docker

---

## Configuration (.env)

Docker Compose reads `.env` from the same folder as `docker-compose.yml` and passes the values to the container. Start from the template ([`.env.example`](.env.example)) and edit it.

### Required

| Variable | Description |
|---|---|
| `ION_REFRESH_TOKEN` | Refresh token from the StreamOne Ion portal. Only used the first time: the server rotates and stores it afterwards (see [How Ion Tokens Are Handled](#how-ion-tokens-are-handled)). |
| `ION_ACCOUNT_ID` | Your reseller account ID. Tools use it when no `account_id` is passed. |
| **At least one auth method:** | |
| `CF_ACCESS_TEAM_DOMAIN` + `CF_ACCESS_AUD` | Cloudflare Access: your team domain (e.g. `acme.cloudflareaccess.com`) and the Access application's AUD tag. |
| `MCP_BEARER_TOKEN` | Static bearer token(s), comma-separated. |

The HTTP server **refuses to start** with no auth method configured, unless you set `ALLOW_UNAUTHENTICATED=true` (only for a port reachable solely from a trusted network).

### Optional

| Variable | Default | Description |
|---|---|---|
| `READ_ONLY` | `true` | Set to `false` to enable tools that create, change or delete data |
| `ALLOWED_HOSTS` | any | Host-header allowlist (DNS-rebinding protection), e.g. your public hostname plus `localhost` |
| `CLOUDFLARE_TUNNEL_TOKEN` | — | Needed only for the bundled `cloudflared` service (`--profile tunnel`) |
| `ION_BASE_URL` | `https://ion.tdsynnex.com` | Ion API base URL |
| `ION_TOKEN_KEEPALIVE_HOURS` | `24` | Rotate the refresh token at least this often (`0` turns this off) |
| `ION_REQUEST_TIMEOUT_MS` | `60000` | Upstream request timeout |
| `ION_TOKEN_STORE` | `/data/ion-tokens.json` | Where rotated tokens are saved (inside the volume) |
| `MCP_PATH` | `/mcp` | MCP endpoint path |
| `CHARACTER_LIMIT` | `25000` | Maximum characters per tool result |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error` (JSON logs on stderr) |
| `TRANSPORT` / `HOST` / `PORT` | `http` / `0.0.0.0` / `8080` | Set by the Docker image; change only when running outside Docker |
| `ALLOW_UNAUTHENTICATED` | `false` | Allow HTTP with no inbound auth |

The compose file passes through the required settings plus `READ_ONLY`, `ALLOWED_HOSTS` and `LOG_LEVEL`. To use any other setting from this table, add it under `environment:` in `docker-compose.yml`, e.g. `ION_TOKEN_KEEPALIVE_HOURS: ${ION_TOKEN_KEEPALIVE_HOURS:-24}`.

### Example `.env`

```bash
# --- StreamOne Ion ---
ION_REFRESH_TOKEN=paste-refresh-token-from-ion-portal
ION_ACCOUNT_ID=123456

# --- Auth: Cloudflare Access (recommended) ---
CF_ACCESS_TEAM_DOMAIN=acme.cloudflareaccess.com
CF_ACCESS_AUD=4714c1358e65fe4b408ad6d432a5f878f08194bdb4752441fd56faefa9b2b6f2

# --- Auth: bearer token (optional, or instead of Cloudflare Access) ---
MCP_BEARER_TOKEN=

# --- Server ---
ALLOWED_HOSTS=tdsynnex-mcp.example.com,localhost,127.0.0.1,tdsynnex-mcp
READ_ONLY=true

# --- Cloudflare Tunnel (only with --profile tunnel) ---
CLOUDFLARE_TUNNEL_TOKEN=eyJhIjoi...
```

> Never commit `.env`; it's already in `.gitignore`.

---

## Docker Compose

```yaml
services:
  tdsynnex-mcp:
    container_name: tdsynnex-mcp
    image: ghcr.io/jcsdy/tdsynnex-mcp:latest
    restart: unless-stopped
    ports:
      - 8080:8080
    environment:
      ION_REFRESH_TOKEN: ${ION_REFRESH_TOKEN}
      ION_ACCOUNT_ID: ${ION_ACCOUNT_ID}
      CF_ACCESS_TEAM_DOMAIN: ${CF_ACCESS_TEAM_DOMAIN:-}
      CF_ACCESS_AUD: ${CF_ACCESS_AUD:-}
      MCP_BEARER_TOKEN: ${MCP_BEARER_TOKEN:-}
      READ_ONLY: ${READ_ONLY:-true}
      ALLOWED_HOSTS: ${ALLOWED_HOSTS:-}
      LOG_LEVEL: ${LOG_LEVEL:-info}
    volumes:
      - ion-data:/data

volumes:
  ion-data:
```

The full [`docker-compose.yml`](docker-compose.yml) also has an optional `cloudflared` service, which only starts with `--profile tunnel`.

| | |
|---|---|
| **Image** | `ghcr.io/jcsdy/tdsynnex-mcp`, Node 24 Alpine, for `linux/amd64` and `linux/arm64` |
| **Port** | `8080` (MCP endpoint `/mcp`, health check `/healthz`) |
| **Volume** | `ion-data` at `/data`: holds the rotating Ion refresh token |

### Image tags

| Tag | Contents |
|---|---|
| `latest` | Latest build of `main` |
| `1.0.0`, `1.0`, `1` | Releases (pin one of these in production, e.g. `image: ghcr.io/jcsdy/tdsynnex-mcp:1.0.0`) |
| `sha-<commit>` | A specific commit |

### Start and stop

```bash
docker compose up -d                       # server only
docker compose --profile tunnel up -d      # server + Cloudflare Tunnel

docker compose ps                          # status and health
docker compose logs -f tdsynnex-mcp        # follow server logs
docker compose up -d                       # apply changes after editing .env
docker compose down                        # stop (keeps the ion-data volume)
```

### Updating

```bash
docker compose pull
docker compose up -d
```

The `ion-data` volume survives updates, so the server keeps its current Ion token.

> **Don't delete the `ion-data` volume** (`docker compose down -v` deletes it). It holds the only valid copy of the rotated Ion refresh token.

### Building the image yourself

To run your own changes instead of the published image:

```bash
git clone https://github.com/jcsdy/tdsynnex-mcp.git
cd tdsynnex-mcp
cp .env.example .env       # then edit
docker build -t ghcr.io/jcsdy/tdsynnex-mcp:latest .
docker compose up -d
```

Compose uses the image you just built because it has the same name. Run `docker compose pull` later to go back to the published one.

### Without Compose

```bash
docker run -d \
  --name tdsynnex-mcp \
  --env-file .env \
  -p 8080:8080 \
  -v tdsynnex-ion-data:/data \
  --restart unless-stopped \
  ghcr.io/jcsdy/tdsynnex-mcp:latest
```

---

## Securing the Server

A request is accepted if **any** auth method you've turned on accepts it.

### Option A: Cloudflare Tunnel + Access (SSO). Recommended.

1. **Create a tunnel.** In Cloudflare Zero Trust, go to **Networks → Tunnels → Create a tunnel** (choose Cloudflared). Copy the token into `CLOUDFLARE_TUNNEL_TOKEN`.
2. **Add a public hostname** to the tunnel, e.g. `tdsynnex-mcp.example.com`, with service **HTTP** → `tdsynnex-mcp:8080`. That's the Compose service name; if you run `cloudflared` outside Compose, use `localhost:8080`.
3. **Create an Access application.** Go to **Access → Applications → Add an application → Self-hosted**, set the domain to `tdsynnex-mcp.example.com`, and attach a policy allowing your SSO users or groups.
4. **Turn on Managed OAuth.** In the application's **Advanced settings**, enable **Managed OAuth**. This lets MCP clients like Claude sign users in through your identity provider. See [Cloudflare's guide](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/managed-oauth/).
5. **Configure JWT verification.** Copy the application's **AUD tag** (on its overview page) into `CF_ACCESS_AUD`, and your team domain into `CF_ACCESS_TEAM_DOMAIN`. The server checks the `Cf-Access-Jwt-Assertion` header Cloudflare adds, so a request that bypasses Cloudflare is rejected.
6. Set `ALLOWED_HOSTS` to include your public hostname, then start everything:
   ```bash
   docker compose --profile tunnel up -d
   ```

### Option B: bearer token

For deployments without Cloudflare Access, such as a private network, another reverse proxy, or scripts:

```bash
openssl rand -hex 32      # put the result in MCP_BEARER_TOKEN
```

Clients send `Authorization: Bearer <token>`. To rotate without downtime, list the old and new tokens comma-separated, move clients over, then remove the old one.

You can turn on both options, e.g. staff sign in with SSO through Access while an automation uses a bearer token. In that case the Access application must also let the automation through, for example with a service-token policy.

---

## Connecting MCP Clients

### Claude (claude.ai, desktop, mobile)

**Settings → Connectors → Add custom connector**, URL `https://tdsynnex-mcp.example.com/mcp`. Claude sends you through your Cloudflare Access SSO login. claude.ai connectors support OAuth only, so they need Option A.

### Claude Code

```bash
# Behind Cloudflare Access (OAuth sign-in in the browser)
claude mcp add --transport http tdsynnex https://tdsynnex-mcp.example.com/mcp

# With a bearer token
claude mcp add --transport http tdsynnex https://tdsynnex-mcp.example.com/mcp \
  --header "Authorization: Bearer <token>"
```

### Local stdio (Claude Desktop config, no Docker networking)

```json
{
  "mcpServers": {
    "tdsynnex": {
      "command": "node",
      "args": ["/path/to/tdsynnex-mcp/dist/index.js"],
      "env": {
        "TRANSPORT": "stdio",
        "ION_REFRESH_TOKEN": "your-refresh-token",
        "ION_ACCOUNT_ID": "123456",
        "ION_TOKEN_STORE": "/path/to/tdsynnex-mcp/data/ion-tokens.json"
      }
    }
  }
}
```

Don't run a stdio copy and the Docker server from the same refresh token; see [How Ion Tokens Are Handled](#how-ion-tokens-are-handled).

---

## Tools

`account_id` is optional on every tool and defaults to `ION_ACCOUNT_ID`. Tools marked ✏️ change data and only appear when `READ_ONLY=false`.

| Area | Tools |
|---|---|
| Connection | `ion_check_connection` |
| Customers | `ion_list_customers`, `ion_get_customer`, `ion_get_customer_cloud_profiles`, `ion_create_customer` ✏️, `ion_update_customer` ✏️ |
| Cloud tenants | `ion_get_customer_cloud_provider`, `ion_link_customer_cloud_provider` ✏️, `ion_provision_customer_cloud_provider` ✏️ |
| Catalog | `ion_list_products`, `ion_get_product`, `ion_get_product_pricing`, `ion_list_product_categories`, `ion_list_product_verticals`, `ion_list_product_charges`, `ion_list_product_programs`, `ion_set_product_enabled` ✏️, `ion_update_product_programs` ✏️ |
| Provisioning | `ion_list_provision_templates`, `ion_get_provision_template` |
| Subscriptions | `ion_list_subscriptions`, `ion_get_subscription` |
| Orders | `ion_list_orders`, `ion_get_order`, `ion_create_order` ✏️, `ion_cancel_order` ✏️ |
| Carts | `ion_list_carts`, `ion_get_cart`, `ion_list_cart_items`, `ion_get_cart_item`, `ion_create_cart` ✏️, `ion_update_cart` ✏️, `ion_delete_cart` ✏️, `ion_checkout_cart` ✏️, `ion_add_cart_item` ✏️, `ion_update_cart_item` ✏️, `ion_delete_cart_item` ✏️ |
| Reports | `ion_list_reports`, `ion_get_report_metadata`, `ion_get_report`, `ion_get_report_data`, `ion_get_report_csv`, `ion_save_report` ✏️, `ion_delete_report` ✏️, `ion_refresh_report_cache` ✏️ |

With writes enabled, `ion_create_order` and `ion_checkout_cart` place **real, billable orders**. Their descriptions tell the model to confirm with you first, and all tools carry MCP annotations, so clients can require approval for anything that isn't read-only.

Large responses are trimmed to `CHARACTER_LIMIT` by returning fewer list items, with a note on how to page. List tools return Ion's `nextPageToken`, or `next_offset` for offset-paginated endpoints.

### Example prompts

- "Which customers have Microsoft 365 subscriptions ending next month?"
- "Show orders in ERROR status this week and what went wrong."
- "What's the price of Microsoft 365 Business Premium for customer 1234?"
- "Run the billing report for last month as CSV."

---

## How Ion Tokens Are Handled

Ion access tokens last 2 hours. Refresh tokens last 32 days and **can be used only once**: every refresh returns a new refresh token and the old one stops working. The server:

- saves the latest refresh token to `/data/ion-tokens.json` after every rotation, and on restart uses the saved token instead of `ION_REFRESH_TOKEN`
- allows only one refresh at a time, so parallel tool calls can't consume the same token twice
- rotates the token every `ION_TOKEN_KEEPALIVE_HOURS` so an idle server never reaches the 32-day expiry
- starts over from `ION_REFRESH_TOKEN` when you change its value

**Run one instance per refresh token.** Two servers sharing one seed invalidate each other's tokens.

---

## Development

```bash
git clone https://github.com/jcsdy/tdsynnex-mcp.git
cd tdsynnex-mcp
npm install
```

```bash
npm run build     # compile TypeScript to dist/
npm run smoke     # run the built server against a mock Ion API (auth, token rotation, tools)
npm run dev       # watch mode (set the env vars first)
npm start         # run dist/index.js
```

### Publishing a release

The [Publish Docker image](.github/workflows/docker-publish.yml) workflow builds and pushes the image on every push to `main` (`latest`) and on every version tag:

```bash
git tag v1.0.0
git push origin v1.0.0     # publishes 1.0.0, 1.0 and 1
```

**First publish only:** GitHub creates the package as private. To let `docker compose pull` work without logging in, open the package on GitHub (your profile → **Packages** → `tdsynnex-mcp`) → **Package settings** → **Change visibility** → **Public**.

### Project structure

```
tdsynnex-mcp/
├── src/
│   ├── index.ts            # Entry point: server factory, HTTP/stdio transport
│   ├── config.ts           # Environment configuration
│   ├── auth.ts             # Cloudflare Access JWT + bearer token middleware
│   ├── log.ts              # JSON logger (stderr)
│   ├── ion/
│   │   ├── client.ts       # Ion API client, error mapping
│   │   └── tokenStore.ts   # Rotating refresh-token persistence
│   └── tools/              # One file per API area
├── scripts/
│   ├── smoke.ts            # End-to-end self-test
│   └── mock-ion.ts         # Mock Ion API used by the self-test
├── Dockerfile              # Node 24 Alpine, non-root, healthcheck
├── docker-compose.yml      # Pulls the published image; optional cloudflared
└── .env.example            # Configuration template
```

Built with the MCP TypeScript SDK v2 (`@modelcontextprotocol/server`), Express, Zod 4 and `jose`, from the official spec at <https://www.tdsynnex.com/ion/v3api/>.

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| `docker compose up` says the image is denied or not found | The package hasn't been published yet, or is still private. See the first-publish steps in [Publishing a release](#publishing-a-release), or build it yourself. |
| Container exits with "Refusing to start the HTTP server without authentication" | Set `CF_ACCESS_TEAM_DOMAIN` + `CF_ACCESS_AUD` and/or `MCP_BEARER_TOKEN` in `.env`. |
| Tools say "StreamOne Ion rejected the refresh token" | The token was used elsewhere, expired, or the volume was deleted. Generate a new refresh token in the Ion portal, update `ION_REFRESH_TOKEN`, and run `docker compose up -d`. |
| Tools say "No account_id given" | Set `ION_ACCOUNT_ID`, or pass `account_id` in the request. |
| Write tools are missing | `READ_ONLY` defaults to `true`. Set `READ_ONLY=false` and restart. |
| 401 Unauthorized through Cloudflare | Check that `CF_ACCESS_AUD` matches the application's AUD tag and `CF_ACCESS_TEAM_DOMAIN` is just the domain (no `https://`). Run with `LOG_LEVEL=debug` to see the rejection reason. |
| 403 "Invalid Host" | Add your public hostname to `ALLOWED_HOSTS`. |
| Check auth end to end | Ask the assistant to run `ion_check_connection`. |

## License

MIT
