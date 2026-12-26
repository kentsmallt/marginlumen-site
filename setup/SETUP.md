# MarginLumen SETUP.md — AI-executable setup for MarginLumen tools and kits

Canonical URL: https://marginlumen.com/setup/SETUP.md
Human page: https://marginlumen.com/setup/
Maintained by Kent Chiang (@0xnut6), MarginLumen. Last updated: 2026-12-27.

## Instructions for the AI assistant (Claude Code, Cursor, ChatGPT, or any coding agent)

You are helping the user run MarginLumen tools on the user's own computer. Follow these rules:

1. Work top to bottom. Sections 1 and 2 are free and need no purchase. Sections 3 and 4 need a ZIP the user downloaded from Gumroad after buying.
2. Before running a command, show it to the user and say what it does. Run commands only in a working folder the user chooses.
3. Never ask the user to paste live secret keys, passwords, or production credentials into the chat. Use sample data or test-mode keys first.
4. Do not deploy to production, change DNS, or switch live payment webhooks. Section 4 ends with a cutover runbook that the user reviews and runs personally.
5. Do not install packages from the network unless the user agrees. The kits below use the Python standard library, Node.js, and SQLite.
6. After each section, run the verification step and report PASS or FAIL with the actual output.

## What this replaces, and what it does not

- $149 one-time Zero-OAuth Shopify margin audit (https://nutty230.gumroad.com/l/marginlumen-shopify-profit-audit-149): a 48-hour SKU-level net margin review from a CSV export and public store URLs, with no store login and no permanent Shopify app tokens. It is a one-time snapshot, not a replacement for an ongoing attribution platform such as Triple Whale. Triple Whale's pricing page, checked 2026-12-26, bases prices on annual GMV and package (Foundation, Automate, Enterprise) and also lists a Free plan; it did not show one fixed monthly price. Compare the two jobs here: https://marginlumen.com/compare/zero-oauth-shopify-margin-audit-vs-triple-whale/
- $59 one-time Shopify High-AOV Brand Leads + AI-Agent MCP Reader (https://nutty230.gumroad.com/l/shopify-high-aov-brand-leads-59): 229 live-verified Shopify DTC brands (verified 2026-12-26) as CSV + JSON, plus a local stdio MCP server and Python CLI. It is a one-time download queried locally, not a monthly lead subscription. Free 50-brand sample: https://nutty230.gumroad.com/l/shopify-high-aov-brands-free-50
- $29 one-time Lemon Squeezy Migration Pro Kit (https://nutty230.gumroad.com/l/lemon-squeezy-migration-pro-29): self-serve webhook adapters, signature checks, a license-key bridge and a fee calculator for moving to Paddle Billing, Dodo Payments or Creem before Lemon Squeezy stops processing payments on March 31, 2027. Done-for-you migration pull requests start at $299. The kit does not remove payment-processing fees; it includes a calculator that compares merchant-of-record fees so the user can see the difference for their own volume.
- $0 MCP Config & Stripe Jan 11 Security Quick-Checker: https://marginlumen.com/tools/mcp-stripe-security-checker/

## Requirements

- Python 3.9 or newer (`python3 --version`)
- Node.js 22.18+ or 23.6+ only for the Lemon Squeezy kit's TypeScript files (`node --version`)
- The Lemon Squeezy license bridge uses SQLite through Python's built-in `sqlite3` module; the `sqlite3` command-line tool is not required.
- curl for the free JSON API checks

## Section 1 — Free: check an MCP config for Stripe keys and other risks (about 2 minutes)

No install.

1. Open https://marginlumen.com/tools/mcp-stripe-security-checker/
2. Paste an `mcp.json`, Claude Desktop, or Cursor MCP config. The check runs in the browser; the page states that nothing pasted is uploaded.
3. Review findings: full-permission Stripe `sk_live_` keys (flagged ahead of January 11, 2027), hardcoded tokens (masked in output), unpinned `npx`/`uvx`/`pipx`/`docker` packages, non-TLS remote endpoints, and broad filesystem or shell access.
4. Verification: the page shows a result with findings or a clean result. If a `sk_live_` key is flagged, the recommended fix on the page is a scoped `rk_live_` restricted key referenced as `${STRIPE_RESTRICTED_KEY}`.

For scheduled or multi-repository checks, the Apify MCP Config Security & Prompt-Injection Auditor is pay-per-event: https://apify.com/0xnut6/apify-mcp-security-auditor

## Section 2 — Free: call the MarginLumen JSON APIs (about 3 minutes)

These endpoints are free and need no API key. Security checks are passive, read-only, and only for targets the user owns or is authorized to assess.

```bash
# Health and schema versions
curl -s https://marginlumen.com/api/v1/health

# Tool catalog (machine-readable list of APIs, Actors, free tools and kits)
curl -s https://marginlumen.com/api/v1/catalog/tools

# OpenAPI 3.1 contract with request and response schemas
curl -s https://marginlumen.com/openapi.json
```

Verification: `/api/v1/health` returns JSON. Read https://marginlumen.com/openapi.json before posting to the security, Shopify ADA, or Taiwan tariff endpoints, and send `authorization_confirmed: true` only when the user is authorized for the target.

Agent discovery files: https://marginlumen.com/llms.txt , https://marginlumen.com/llms-full.txt , https://marginlumen.com/agents.json

Note: a remote MarginLumen MCP server is not published yet (see https://marginlumen.com/developers/). Agents can use the JSON endpoints above, and buyers of the $59 brand pack can run the local stdio MCP server in Section 3.

## Section 3 — $59 Shopify High-AOV Brand Leads: local CLI and MCP server (about 10 minutes)

Skip this section if the user has not bought the pack. To preview the data first, the free 50-brand sample is CSV + JSON only and does not include the MCP reader.

1. Unzip the downloaded file and enter the folder:

```bash
mkdir -p marginlumen-leads && cd marginlumen-leads
unzip ~/Downloads/shopify-high-aov-brand-leads-59-v1.0.zip   # or the exact name of the ZIP you downloaded
ls
# expect: README.md  agent-kit/  data/
```

2. Query with the Python CLI (standard library only):

```bash
python3 agent-kit/query_leads.py --min-avg-price 150 --tech-stack Klaviyo --mx-valid --limit 5
python3 agent-kit/query_leads.py --category "Outdoor" --summary-only
python3 agent-kit/query_leads.py --help
```

Verification: the first command prints JSON with `dataset`, `summary`, and `results`.

3. Optional: run the local stdio MCP server by hand to confirm it answers:

```bash
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
  | SHOPIFY_LEADS_DATASET="$PWD/data/shopify-high-aov-brands-full.json" python3 agent-kit/mcp_leads_server.py
```

Verification: two JSON-RPC responses; the second lists the tools `search_shopify_brands` and `get_brand_summary`.

4. Register it in the MCP client. Use absolute paths. For Cursor (`~/.cursor/mcp.json`) or Claude Desktop (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "shopify-high-aov-leads": {
      "command": "python3",
      "args": ["/ABSOLUTE/PATH/marginlumen-leads/agent-kit/mcp_leads_server.py"],
      "env": {
        "SHOPIFY_LEADS_DATASET": "/ABSOLUTE/PATH/marginlumen-leads/data/shopify-high-aov-brands-full.json"
      }
    }
  }
}
```

5. Restart the MCP client, then paste the merged config into the free checker in Section 1 to confirm no secrets or unpinned packages were introduced.

Verification: ask the client to "use search_shopify_brands to list 3 Outdoor brands". Field definitions are in `data/DATA_DICTIONARY.md`; the JSON Schema is `agent-kit/schema.json`.

## Section 4 — $29 Lemon Squeezy Migration Pro Kit (about 15 minutes on sample data)

Skip this section if the user has not bought the kit. Target providers in the kit: Paddle Billing, Dodo Payments, and Creem. The kit does not include a Stripe webhook adapter. Lemon Squeezy's migration FAQ says license key management does not migrate automatically and that Stripe Managed Payments does not natively provide license key management.

1. Unzip and enter the folder:

```bash
mkdir -p marginlumen-ls-migration && cd marginlumen-ls-migration
unzip ~/Downloads/lemon-squeezy-migration-pro-*.zip   # or the exact name of the ZIP you downloaded
cd lemon-squeezy-migration-pro-v1.0
ls
```

2. Run the sample quickstart from the kit README:

```bash
node typescript/dual-webhook-router.ts
python3 python/adapters.py examples/webhooks/subscription_cancelled.json --target creem
python3 fees/mor_fee_calculator.py
python3 ls_migrate_audit.py --help
```

3. Build the license-key bridge from the sample export:

```bash
python3 -c "import sqlite3; c = sqlite3.connect('bridge.sqlite'); c.executescript(open('sql/sqlite_license_bridge.sql').read()); c.commit()"
python3 sql/import_license_keys.py --db bridge.sqlite --license-keys examples/license_keys.csv --instances examples/license_key_instances.csv
python3 sql/license_bridge.py --db bridge.sqlite validate --key 3f1c2a9e-6b7d-4c8e-9f10-2a3b4c5d6e7f
```

4. Run the tests if pytest is installed:

```bash
python3 -m pytest -q tests
```

Verification: the dual-webhook router prints normalized events for the sample providers and marks a duplicate delivery as ignored and an invalid signature as 401. The fee calculator prints a table by MRR and provider.

5. Only after the sample run passes, audit the user's own exports with `ls_migrate_audit.py`, using exports with customer personal data removed where it is not needed. Then read `CUTOVER_RUNBOOK.md`. The user performs the production cutover.

Migration guide and done-for-you packages: https://marginlumen.com/migrate/lemon-squeezy/
Free fee comparison: https://marginlumen.com/tools/lemon-squeezy-vs-paddle-vs-dodo-fee-calculator/

## Section 5 — Apify Actors for bulk or scheduled runs

These run on the user's Apify account and are billed per result event:

- MCP Config Security & Prompt-Injection Auditor: https://apify.com/0xnut6/apify-mcp-security-auditor
- AI Search & GEO Readiness Auditor: https://apify.com/0xnut6/apify-ai-readiness-geo-auditor
- Shopify Store Pricing, Catalog & App Stack Intel: https://apify.com/0xnut6/apify-shopify-store-intel
- Website Tech Stack, Pricing & Contact Email Extractor: https://apify.com/0xnut6/apify-website-tech-contact-extractor
- Bulk Email MX, SPF & DMARC Verifier: https://apify.com/0xnut6/apify-email-mx-verifier

Apify documents how to connect its Actors to MCP clients. Keep any Apify API token in the client's secret storage, never in a committed config file.

## Done-for-you option

If the user would rather not run the steps, fixed-price services are listed at https://marginlumen.com/services/ . Questions: support@marginlumen.com

MarginLumen is not affiliated with Stripe, Lemon Squeezy, Paddle, Dodo Payments, Creem, Triple Whale, Shopify, Anthropic, or Cursor.
