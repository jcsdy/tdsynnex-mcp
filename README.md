# TD SYNNEX StreamOne Ion MCP Server

[![CI](https://github.com/jcsdy/tdsynnex-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/jcsdy/tdsynnex-mcp/actions/workflows/ci.yml)
[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-26-brightgreen.svg)](https://nodejs.org/)

**Give your AI assistant direct access to TD SYNNEX StreamOne® Ion.** Look up customers, browse the catalog and pricing, review subscriptions and orders, and run billing reports through natural language.

This is a [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) server that connects Claude (or any MCP-compatible client) to the [StreamOne Ion v3 API](https://www.tdsynnex.com/ion/v3api/). It runs in Docker and is designed to be published with **Cloudflare Tunnel** behind **Cloudflare Access** (SSO), with a bearer token option for deployments that don't use Access.

> **Read-only by default.** Out of the box, the server exposes only the 27 tools that read data. Set `READ_ONLY=false` to enable the 18 tools that create orders, change customers, delete carts, and so on.

## Table of Contents

- [Quick Start](#quick-start)
- [Prerequisites](#prerequisites)
- [Getting Your TD SYNNEX Credentials](#getting-your-td-synnex-credentials)
- [Configuration (.env)](#configuration-env)
- [Docker Compose](#docker-compose)
- [Securing the Server](#securing-the-server)
  - [Cloudflare Tunnel + Access](#option-a-cloudflare-tunnel--access-sso-recommended)
  - [Bearer token](#option-b-bearer-token)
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

# 3. Start (using Cloudflare? Finish the Cloudflare steps first, see below)
docker compose up -d

# 4. Check it's running
curl http://127.0.0.1:8080/health
docker compose logs -f tdsynnex-mcp
```

The MCP endpoint is `http://<host>:8080/mcp`. To publish it with Cloudflare Tunnel, keep the container stopped until you've finished the steps in [Securing the Server](#securing-the-server).

---

## Prerequisites

- **Docker** with the Compose plugin (`docker compose version` should work)
- A **TD SYNNEX StreamOne Ion reseller account** with API access. You'll need a **refresh token** and your **account ID**; see [Getting Your TD SYNNEX Credentials](#getting-your-td-synnex-credentials).
- One of:
  - a **Cloudflare** account with a domain, for Cloudflare Tunnel + Access (recommended), or
  - a **bearer token** you generate yourself (`openssl rand -hex 32`)
- Node.js 26 only if you want to build or run without Docker

---

## Getting Your TD SYNNEX Credentials

### Refresh token (`ION_REFRESH_TOKEN`)

1. Log in to the [StreamOne Ion portal](https://ion.tdsynnex.com).
2. Go to **Settings → Users**.
3. Select the user the server should act as, then click **Edit**.
4. Under **OAuth credentials**, click **Request New Credentials**.
5. Copy the **refresh token** straight into `ION_REFRESH_TOKEN` in your `.env`.

> **Use the refresh token, not the API key.** **Settings → Account Information** also shows an **API Key** and **API Secret**. Those are for TD SYNNEX's older platform billing API (HTTP basic auth), and this server can't use them. Don't click **Generate New API Keys** there either: it would break anything already using those keys.

Things to know:

- **The server can do whatever that user can do in Ion.** Pick a user whose role matches what you want the AI to have access to, and keep `READ_ONLY=true` (the default) unless you need writes.
- **Don't test the token with curl or Postman first.** Refresh tokens are single-use, so testing it uses it up before the server does.
- **Clicking Request New Credentials again issues a fresh token.** Do that whenever you need to re-seed the server, for example after losing the `ion-data` volume.
- **No OAuth credentials section on the user page?** The v3 API isn't enabled on your account. Ask TD SYNNEX support or your account manager to turn it on.

### Account ID (`ION_ACCOUNT_ID`)

Your numeric reseller account ID in StreamOne Ion. Tools use it whenever a request doesn't specify `account_id`. If you can't find it in the portal, TD SYNNEX support can confirm it.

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
| **Image** | `ghcr.io/jcsdy/tdsynnex-mcp`, Node 26 Alpine, for `linux/amd64` and `linux/arm64` |
| **Port** | `8080` (MCP endpoint `/mcp`, health check `/health`) |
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

Cloudflare Tunnel publishes the server without opening any ports. Cloudflare Access puts your SSO login in front of it, and its **Managed OAuth** feature lets Claude complete that login. The server itself has no login page: it checks the signed token (`Cf-Access-Jwt-Assertion`) that Access adds to every request, so anything that bypasses Cloudflare is rejected.

> **Keep the Docker container stopped until step 5.** The tunnel route goes live before the Access policy exists, so starting the container last means the server is never reachable without protection. If it's already running, stop it with `docker compose down`.

All of these steps are in the [Cloudflare dashboard](https://dash.cloudflare.com/). Replace `example.com` with your own domain.

#### 1. Add a tunnel route

1. Go to **Networking → Tunnels** and open your tunnel. If you don't have one, click **Create Tunnel** first.
2. Open the **Routes** tab and click **Add route**.
3. Choose **Published application**.
4. Fill in the route and save it:

| Setting | Value |
|---|---|
| **Subdomain** | `tdsynnex-mcp` |
| **Domain** | Your domain, e.g. `example.com` |
| **Path** | Leave empty |
| **Service URL** | `http://<docker-host-ip>:8080` |

The port is the left-hand number under `ports:` in `docker-compose.yml`. If you run several MCP servers on one host, give each its own, e.g. `8083:8080`, and use that port here.

<details>
<summary>Using the bundled <code>cloudflared</code> container instead</summary>

If you don't already run `cloudflared` somewhere, the compose file includes one. Copy the tunnel token (the long `eyJ...` string in the tunnel's install command) into `CLOUDFLARE_TUNNEL_TOKEN` in your `.env`, and set the **Service URL** to `http://tdsynnex-mcp:8080`.

</details>

#### 2. Add the MCP server

1. Go to **Zero Trust → Access controls → MCP Portals**, open the **MCP servers** tab and click **Add MCP server**.
2. Fill in the form:

| Setting | Value |
|---|---|
| **Server name** | e.g. `TD SYNNEX MCP` |
| **HTTP URL** | `https://tdsynnex-mcp.example.com/mcp` (with `/mcp` on the end) |
| **Server ID** | `tdsynnex-mcp` |
| **Authentication type** | **OAuth** |
| **OAuth credentials** | **Automatic (recommended)** |
| **Protect this server with Managed OAuth** | On |
| **Access policies** | Add an existing **Allow** policy, or click **Create new policy**, for your SSO group or email domain. Only these people will be able to use the connector. |

3. Click **Save and connect server**.
4. The **Managed OAuth configuration** screen shows the **Application audience (AUD)** and **Team domain**. Copy both; you need them in step 4.
5. Click **Verify and connect**. When the `cloudflareaccess.com` sign-in page appears, press your browser's **Back** button. The container is still stopped, so the connection can't finish, but the MCP server is still created.

#### 3. Update the Access application

Adding the MCP server also creates an Access application with the same name. Don't create a second one for this hostname.

1. Go to **Zero Trust → Access controls → Applications** and open the new application, e.g. `TD SYNNEX MCP`.
2. On **Application details**, under **Authentication**, choose your identity provider in **Choose available identity providers for this application**.
3. Open the **Additional settings** tab and find **Managed OAuth**.
4. Turn on **Allow localhost clients** and **Allow loopback clients** (needed for Claude Code and other local tools).
5. Under **Allowed redirect URIs**, keep the existing entries and use **Add URI** to add both of these:

   ```text
   https://claude.ai/api/mcp/auth_callback
   https://claude.com/api/mcp/auth_callback
   ```

6. Save the application.

**Grant session duration** sets how long Claude stays connected before you sign in again. The default, **Same as session duration**, follows the application's session duration (e.g. 24 hours). Set it longer, e.g. `168h` (7 days), to sign in less often.

#### 4. Add the Access details to `.env`

Use the values you copied in step 2:

```bash
CF_ACCESS_TEAM_DOMAIN=yourteam.cloudflareaccess.com
CF_ACCESS_AUD=<the Application audience (AUD)>
ALLOWED_HOSTS=tdsynnex-mcp.example.com,localhost,127.0.0.1
```

Keep `127.0.0.1` in `ALLOWED_HOSTS`: Docker's health check uses it.

#### 5. Start the container

Now that the hostname is protected, start the server:

```bash
docker compose up -d
docker compose logs -f tdsynnex-mcp
```

If you use the bundled `cloudflared`, start both with `docker compose --profile tunnel up -d` instead.

Then [add the connector in Claude](#claude-claudeai-desktop-mobile).

Cloudflare's **MCP servers** list may show an error for this server because it was offline when you added it. To clear it, open the server's **⋯** menu, choose **Re-authenticate server** and sign in.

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

1. In Claude, go to **Settings → Connectors → Add custom connector**.
2. Enter a name, e.g. `TD SYNNEX`, and the URL `https://tdsynnex-mcp.example.com/mcp` (with `/mcp` on the end). Leave **Advanced settings** empty.
3. Click **Add**, then **Connect**. Claude opens your Cloudflare Access login; sign in with SSO.
4. Once connected, ask Claude to run `ion_check_connection` to confirm the TD SYNNEX side works.

claude.ai connectors support OAuth only, so they need [Option A](#option-a-cloudflare-tunnel--access-sso-recommended). On a Team or Enterprise plan, an owner may need to add the connector for the organisation first.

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

`account_id` is optional on every tool and defaults to `ION_ACCOUNT_ID`. Read tools are always available. Write tools create, change or delete data in Ion and only appear when `READ_ONLY=false`.

| Area | Read | Write |
|---|---|---|
| Connection | `ion_check_connection` | – |
| Customers | `ion_list_customers`, `ion_get_customer`, `ion_get_customer_cloud_profiles` | `ion_create_customer`, `ion_update_customer` |
| Cloud tenants | `ion_get_customer_cloud_provider` | `ion_link_customer_cloud_provider`, `ion_provision_customer_cloud_provider` |
| Catalog | `ion_list_products`, `ion_get_product`, `ion_get_product_pricing`, `ion_list_product_categories`, `ion_list_product_verticals`, `ion_list_product_charges`, `ion_list_product_programs` | `ion_set_product_enabled`, `ion_update_product_programs` |
| Provisioning | `ion_list_provision_templates`, `ion_get_provision_template` | – |
| Subscriptions | `ion_list_subscriptions`, `ion_get_subscription` | – |
| Orders | `ion_list_orders`, `ion_get_order` | `ion_create_order`, `ion_cancel_order` |
| Carts | `ion_list_carts`, `ion_get_cart`, `ion_list_cart_items`, `ion_get_cart_item` | `ion_create_cart`, `ion_update_cart`, `ion_delete_cart`, `ion_checkout_cart`, `ion_add_cart_item`, `ion_update_cart_item`, `ion_delete_cart_item` |
| Reports | `ion_list_reports`, `ion_get_report_metadata`, `ion_get_report`, `ion_get_report_data`, `ion_get_report_csv` | `ion_save_report`, `ion_delete_report`, `ion_refresh_report_cache` |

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
├── Dockerfile              # Node 26 Alpine, non-root, healthcheck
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
| No **OAuth credentials** section on the Ion user page | The v3 API isn't enabled on your Ion account. Ask TD SYNNEX support or your account manager. |
| Claude's sign-in fails with a redirect URI error | Add both Claude callback URLs to **Allowed redirect URIs** in the Access application's Managed OAuth settings. |
| Sign-in works but every tool call gets 401 | `CF_ACCESS_AUD` doesn't match the application's AUD, or `CF_ACCESS_TEAM_DOMAIN` isn't your team domain. The logs show "Rejected Cloudflare Access JWT". |
| Container shows `unhealthy` | `ALLOWED_HOSTS` is set but doesn't include `127.0.0.1`. |
| 403 "Invalid Host" | Add the hostname in the error to `ALLOWED_HOSTS`. |
| Check auth end to end | Ask the assistant to run `ion_check_connection`. |

## License

Apache License 2.0. See [LICENSE](LICENSE).
