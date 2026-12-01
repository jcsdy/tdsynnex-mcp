# tdsynnex-mcp

An [MCP](https://modelcontextprotocol.io) server for the **TD SYNNEX StreamOne® Ion v3 API**. It lets Claude and other MCP clients work with your Ion reseller account: customers, the product catalog, subscriptions, orders, carts, provisioning templates and billing reports.

- Runs in **Docker Compose** on Node 24, over Streamable HTTP
- Built to sit behind **Cloudflare Tunnel + Cloudflare Access** (SSO), and verifies the Access JWT itself
- Has an optional **bearer token** for deployments without Cloudflare Access
- Handles Ion's **single-use, rotating refresh tokens**: each new token is saved to a volume, refreshes never run concurrently, and the token is rotated before it can expire
- Has a **read-only mode** that hides every tool that writes data

Built from the official spec at <https://www.tdsynnex.com/ion/v3api/>.

---

## Quick start

```bash
git clone https://github.com/jcsdy/tdsynnex-mcp.git
cd tdsynnex-mcp
cp .env.example .env
# edit .env: ION_REFRESH_TOKEN, ION_ACCOUNT_ID, and Cloudflare Access and/or MCP_BEARER_TOKEN
docker compose up -d --build
curl http://127.0.0.1:3000/healthz
```

The MCP endpoint is `http://<host>:3000/mcp`.

### StreamOne Ion credentials

1. In the StreamOne Ion portal, open the API settings and generate a **refresh token**.
2. Put it in `ION_REFRESH_TOKEN`, and your reseller account ID in `ION_ACCOUNT_ID`.

Ion access tokens last 2 hours. Refresh tokens last 32 days and **can be used only once**: every refresh returns a new refresh token and the old one stops working. The server:

- saves the latest refresh token to `/data/ion-tokens.json` (the `ion-data` volume) after every rotation, and on restart uses the saved token instead of the original seed
- allows only one refresh at a time, so parallel tool calls can't consume the same token twice
- rotates the token every `ION_TOKEN_KEEPALIVE_HOURS` (default 24) so an idle server never reaches the 32-day expiry
- starts over from `ION_REFRESH_TOKEN` when you change its value (to re-seed after a token is lost)

> **Don't delete the `ion-data` volume, and run only one instance per refresh token.** Two servers sharing one seed will invalidate each other's tokens. If a token is lost, generate a new one in the portal, update `.env`, and run `docker compose up -d`.

---

## Securing it

When run over HTTP, the server **refuses to start without inbound auth** unless you set `ALLOW_UNAUTHENTICATED=true`. You can turn on either or both methods below. A request is accepted if any method you've turned on accepts it.

### Option A: Cloudflare Tunnel + Access (SSO). Recommended.

1. **Tunnel.** In Cloudflare Zero Trust, go to **Networks → Tunnels**, create a tunnel, and copy its token into `CLOUDFLARE_TUNNEL_TOKEN`. Add a public hostname, for example `tdsynnex-mcp.example.com`, with service `http://tdsynnex-mcp:3000`. Then run:
   ```bash
   docker compose --profile tunnel up -d --build
   ```
   (If you already run `cloudflared` somewhere else, skip the profile and point it at the published port.)
2. **Access application.** Go to **Access → Applications → Add → Self-hosted**, and set the domain to `tdsynnex-mcp.example.com`. Attach a policy that allows your SSO users or groups.
3. **Managed OAuth for MCP clients.** In the application's **Advanced settings**, turn on **Managed OAuth**. This makes Access the OAuth authorization server, so Claude can sign users in through your identity provider. See [Cloudflare's guide](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/managed-oauth/).
4. **JWT verification at the origin.** Copy the application's **AUD tag** into `CF_ACCESS_AUD`, and your team domain (for example `acme.cloudflareaccess.com`) into `CF_ACCESS_TEAM_DOMAIN`. The server checks the `Cf-Access-Jwt-Assertion` header against your team's signing keys, so a request that bypasses Cloudflare is rejected.
5. Set `ALLOWED_HOSTS` to your public hostname (plus `localhost` if you want to reach the server locally).

Then add `https://tdsynnex-mcp.example.com/mcp` as a custom connector in Claude.

### Option B: bearer token

For deployments without Cloudflare Access, such as a private network, a different reverse proxy, or scripts:

```bash
openssl rand -hex 32   # put the result in MCP_BEARER_TOKEN (comma-separate several for rotation)
```

Clients send `Authorization: Bearer <token>`. For example, with Claude Code:

```bash
claude mcp add --transport http tdsynnex https://tdsynnex-mcp.example.com/mcp \
  --header "Authorization: Bearer <token>"
```

> The claude.ai web and desktop custom connector supports OAuth only, not static headers. For claude.ai, use Option A.

You can turn on both options. For example, staff use SSO through Access while an automation uses a bearer token. If both are on, the Access application must let the automation through, for example with a service-token policy or a bypass rule for its path.

---

## Tools

`account_id` is optional on every tool and defaults to `ION_ACCOUNT_ID`. Tools marked ✏️ change data and are hidden when `READ_ONLY=true`.

| Area | Tools |
|---|---|
| Connection | `ion_check_connection` |
| Customers | `ion_list_customers`, `ion_get_customer`, `ion_create_customer` ✏️, `ion_update_customer` ✏️, `ion_get_customer_cloud_profiles` |
| Cloud tenants | `ion_get_customer_cloud_provider`, `ion_link_customer_cloud_provider` ✏️, `ion_provision_customer_cloud_provider` ✏️ |
| Catalog | `ion_list_products`, `ion_get_product`, `ion_get_product_pricing`, `ion_list_product_categories`, `ion_list_product_verticals`, `ion_list_product_charges`, `ion_list_product_programs`, `ion_set_product_enabled` ✏️, `ion_update_product_programs` ✏️ |
| Provisioning | `ion_list_provision_templates`, `ion_get_provision_template` |
| Subscriptions | `ion_list_subscriptions`, `ion_get_subscription` |
| Orders | `ion_list_orders`, `ion_get_order`, `ion_create_order` ✏️, `ion_cancel_order` ✏️ |
| Carts | `ion_list_carts`, `ion_get_cart`, `ion_create_cart` ✏️, `ion_update_cart` ✏️, `ion_delete_cart` ✏️, `ion_checkout_cart` ✏️, `ion_list_cart_items`, `ion_get_cart_item`, `ion_add_cart_item` ✏️, `ion_update_cart_item` ✏️, `ion_delete_cart_item` ✏️ |
| Reports | `ion_list_reports`, `ion_get_report_metadata`, `ion_get_report`, `ion_get_report_data`, `ion_get_report_csv`, `ion_save_report` ✏️, `ion_delete_report` ✏️, `ion_refresh_report_cache` ✏️ |

`ion_create_order` and `ion_checkout_cart` place **real, billable orders**. Their descriptions tell the model to confirm with the user first, and they carry MCP annotations, so clients can require approval for every tool that isn't read-only.

Large responses are trimmed to `CHARACTER_LIMIT` characters by returning fewer list items, with a note on how to page. List tools return Ion's `nextPageToken`, or `next_offset` for offset-paginated endpoints.

Not exposed: the deprecated `GetCustomerCloudProfile` (superseded by `ion_get_customer_cloud_profiles`) and the streaming CSV endpoint (`ion_get_report_csv` covers it).

---

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `ION_REFRESH_TOKEN` | — | Seed refresh token from the Ion portal |
| `ION_ACCOUNT_ID` | — | Default reseller account ID |
| `ION_BASE_URL` | `https://ion.tdsynnex.com` | API base URL |
| `ION_TOKEN_STORE` | `/data/ion-tokens.json` (Docker) | Where rotated tokens are saved |
| `ION_TOKEN_KEEPALIVE_HOURS` | `24` | Rotate the refresh token at least this often (`0` turns this off) |
| `ION_REQUEST_TIMEOUT_MS` | `60000` | Upstream request timeout |
| `CF_ACCESS_TEAM_DOMAIN` | — | e.g. `acme.cloudflareaccess.com` |
| `CF_ACCESS_AUD` | — | Access application AUD tag(s), comma-separated |
| `MCP_BEARER_TOKEN` / `MCP_BEARER_TOKENS` | — | Static bearer token(s), comma-separated |
| `ALLOW_UNAUTHENTICATED` | `false` | Allow HTTP with no inbound auth |
| `ALLOWED_HOSTS` | any | Host-header allowlist (DNS-rebinding protection) |
| `READ_ONLY` | `false` | Hide all write tools |
| `TRANSPORT` | `http` | `http` or `stdio` |
| `HOST` / `PORT` / `MCP_PATH` | `0.0.0.0` / `3000` / `/mcp` | Listener |
| `CHARACTER_LIMIT` | `25000` | Maximum characters per tool result |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error` (JSON logs on stderr) |

`GET /healthz` is unauthenticated, and returns liveness information only, with no upstream calls.

---

## Development

```bash
npm install
npm run build
npm run smoke     # runs the built server against a mock Ion API (auth, token rotation, tools)
npm run dev       # tsx watch; set env vars first
```

For local stdio use, for example with Claude Desktop, set `TRANSPORT=stdio` and run `node dist/index.js`.

Built with the MCP TypeScript SDK v2 (`@modelcontextprotocol/server`), Express, Zod 4 and `jose`.

## License

MIT
