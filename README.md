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

```bash
# 1. Clone
git clone https://github.com/jcsdy/tdsynnex-mcp.git
cd tdsynnex-mcp

# 2. Configure
cp .env.example .env
nano .env        # set ION_REFRESH_TOKEN, ION_ACCOUNT_ID, and an auth method (see below)

# 3. Build and start
docker compose up -d --build

# 4. Check it's running
curl http://127.0.0.1:3000/healthz
docker compose logs -f tdsynnex-mcp
```

The MCP endpoint is `http://127.0.0.1:3000/mcp`. To publish it with Cloudflare Tunnel, see [Securing the Server](#securing-the-server).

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

Copy the template and edit it:

```bash
cp .env.example .env
```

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
| `MCP_HOST_PORT` | `3000` | Host port Compose publishes on `127.0.0.1` |
| `ION_BASE_URL` | `https://ion.tdsynnex.com` | Ion API base URL |
| `ION_TOKEN_KEEPALIVE_HOURS` | `24` | Rotate the refresh token at least this often (`0` turns this off) |
| `ION_REQUEST_TIMEOUT_MS` | `60000` | Upstream request timeout |
| `ION_TOKEN_STORE` | `/data/ion-tokens.json` | Where rotated tokens are saved (inside the volume) |
| `MCP_PATH` | `/mcp` | MCP endpoint path |
| `CHARACTER_LIMIT` | `25000` | Maximum characters per tool result |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error` (JSON logs on stderr) |
| `TRANSPORT` / `HOST` / `PORT` | `http` / `0.0.0.0` / `3000` | Set by the Docker image; change only when running outside Docker |
| `ALLOW_UNAUTHENTICATED` | `false` | Allow HTTP with no inbound auth |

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

The compose file defines two services:

| Service | Purpose |
|---|---|
| `tdsynnex-mcp` | The MCP server. Built from the local `Dockerfile` (Node 24 Alpine), published on `127.0.0.1:3000`, with the `ion-data` volume mounted at `/data`. |
| `cloudflared` | Optional Cloudflare Tunnel connector, only started with `--profile tunnel`. |

### Build and start

```bash
# Server only (you publish it yourself, or run cloudflared elsewhere)
docker compose up -d --build

# Server + Cloudflare Tunnel
docker compose --profile tunnel up -d --build
```

### Day-to-day commands

```bash
docker compose ps                         # status and health
docker compose logs -f tdsynnex-mcp       # follow server logs
docker compose restart tdsynnex-mcp       # restart after editing .env
docker compose down                       # stop (keeps the ion-data volume)
```

### Updating

```bash
git pull
docker compose up -d --build
```

The `ion-data` volume survives rebuilds, so the server keeps its current Ion token.

### Building the image without Compose

```bash
docker build -t tdsynnex-mcp:latest .

docker run -d \
  --name tdsynnex-mcp \
  --env-file .env \
  -p 127.0.0.1:3000:3000 \
  -v tdsynnex-ion-data:/data \
  --restart unless-stopped \
  tdsynnex-mcp:latest
```

> **Don't delete the `ion-data` volume** (`docker compose down -v` deletes it). It holds the only valid copy of the rotated Ion refresh token.

---

## Securing the Server

A request is accepted if **any** auth method you've turned on accepts it.

### Option A: Cloudflare Tunnel + Access (SSO). Recommended.

1. **Create a tunnel.** In Cloudflare Zero Trust, go to **Networks → Tunnels → Create a tunnel** (choose Cloudflared). Copy the token into `CLOUDFLARE_TUNNEL_TOKEN`.
2. **Add a public hostname** to the tunnel, e.g. `tdsynnex-mcp.example.com`, with service **HTTP** → `tdsynnex-mcp:3000`. That's the Compose service name; if you run `cloudflared` outside Compose, use `localhost:3000`.
3. **Create an Access application.** Go to **Access → Applications → Add an application → Self-hosted**, set the domain to `tdsynnex-mcp.example.com`, and attach a policy allowing your SSO users or groups.
4. **Turn on Managed OAuth.** In the application's **Advanced settings**, enable **Managed OAuth**. This lets MCP clients like Claude sign users in through your identity provider. See [Cloudflare's guide](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/managed-oauth/).
5. **Configure JWT verification.** Copy the application's **AUD tag** (on its overview page) into `CF_ACCESS_AUD`, and your team domain into `CF_ACCESS_TEAM_DOMAIN`. The server checks the `Cf-Access-Jwt-Assertion` header Cloudflare adds, so a request that bypasses Cloudflare is rejected.
6. Set `ALLOWED_HOSTS` to include your public hostname, then start everything:
   ```bash
   docker compose --profile tunnel up -d --build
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
├── docker-compose.yml      # Server + optional cloudflared
└── .env.example            # Configuration template
```

Built with the MCP TypeScript SDK v2 (`@modelcontextprotocol/server`), Express, Zod 4 and `jose`, from the official spec at <https://www.tdsynnex.com/ion/v3api/>.

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| Container exits with "Refusing to start the HTTP server without authentication" | Set `CF_ACCESS_TEAM_DOMAIN` + `CF_ACCESS_AUD` and/or `MCP_BEARER_TOKEN` in `.env`. |
| Tools say "StreamOne Ion rejected the refresh token" | The token was used elsewhere, expired, or the volume was deleted. Generate a new refresh token in the Ion portal, update `ION_REFRESH_TOKEN`, and run `docker compose up -d`. |
| Tools say "No account_id given" | Set `ION_ACCOUNT_ID`, or pass `account_id` in the request. |
| Write tools are missing | `READ_ONLY` defaults to `true`. Set `READ_ONLY=false` and restart. |
| 401 Unauthorized through Cloudflare | Check that `CF_ACCESS_AUD` matches the application's AUD tag and `CF_ACCESS_TEAM_DOMAIN` is just the domain (no `https://`). Run with `LOG_LEVEL=debug` to see the rejection reason. |
| 403 "Invalid Host" | Add your public hostname to `ALLOWED_HOSTS`. |
| Check auth end to end | Ask the assistant to run `ion_check_connection`. |

## License

MIT
