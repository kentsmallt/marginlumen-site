// Cloudflare Pages Function: /api/v1/* (and /api/v1)
// Wraps the shared API handler (functions/_lib/*, byte-identical copies of the worker sources)
// so every /api/v1/* response is real JSON, never the SPA HTML fallback.
//
// Access model (2026-12-26): the /api/v1/* endpoints are FREE, OPEN, deterministic JSON endpoints.
// No API key, license key or per-call payment is required. The shared handler still contains its
// legacy payment gate, so for POST requests to the tool endpoints (unless ?preview=true is asked
// for) this wrapper authorizes the call internally with a private in-process key that is added to
// env.API_KEYS_CSV for this request only. The caller never sees or needs that key, and the full
// (non-preview) report is returned. ?preview=true still returns the shorter preview.
import { handleRequest } from "../../_lib/index.mjs";

const TOOL_ROUTES = new Set([
  "/api/v1/trade/tw-tariff-calc",
  "/api/v1/security/posture-audit",
  "/api/v1/ecommerce/shopify-ada-audit",
]);

const INTERNAL_OPEN_KEY = "ml_internal_open_access_v1";

const UPGRADE = {
  bulk_and_scheduled_runs: "https://apify.com/0xnut6",
  done_for_you_services: "https://marginlumen.com/services/",
  free_tools: "https://marginlumen.com/tools/",
  developers: "https://marginlumen.com/developers/",
};

const OPEN_BILLING = {
  model: "free_open",
  price: "free",
  authentication: "none",
  payment_required: false,
  note: "All /api/v1/* endpoints are free, open, deterministic JSON endpoints. No API key or payment is required.",
  optional_preview: "Append ?preview=true for a shorter preview of the same schema.",
  upgrade: { ...UPGRADE },
};

const OPEN_PRICING = "Free open JSON endpoint (no API key); bulk/scheduled runs via Apify Pay-Per-Event; done-for-you work at https://marginlumen.com/services/";

function normalizePath(url) {
  return url.pathname.replace(/\/+$/, "") || "/";
}

// Returns { request, env, opened } with the internal authorization applied when appropriate.
function openAccess(request, env) {
  const url = new URL(request.url);
  const path = normalizePath(url);
  if (request.method !== "POST" || !TOOL_ROUTES.has(path)) return { request, env, opened: false };
  if (url.searchParams.get("preview") === "true") return { request, env, opened: false };
  const headers = new Headers(request.headers);
  headers.set("X-API-Key", INTERNAL_OPEN_KEY);
  // Legacy per-call payment headers are irrelevant for open access; drop them so the shared
  // handler never contacts an external payment facilitator.
  headers.delete("PAYMENT-SIGNATURE");
  headers.delete("X-PAYMENT");
  const keys = String(env.API_KEYS_CSV || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  keys.push(INTERNAL_OPEN_KEY);
  const opened = new Request(request.url, {
    method: "POST",
    headers,
    body: request.body,
    duplex: "half",
  });
  return { request: opened, env: { ...env, API_KEYS_CSV: keys.join(",") }, opened: true };
}

function stripPaymentHeaders(headers) {
  for (const name of ["PAYMENT-REQUIRED", "X-PAYMENT-REQUIRED", "PAYMENT-RESPONSE", "X-PAYMENT-RESPONSE", "WWW-Authenticate"]) headers.delete(name);
  const expose = headers.get("Access-Control-Expose-Headers");
  if (expose) {
    const kept = expose.split(",").map((s) => s.trim()).filter((s) => s && !/payment/i.test(s));
    if (kept.length) headers.set("Access-Control-Expose-Headers", kept.join(", "));
    else headers.delete("Access-Control-Expose-Headers");
  }
  return headers;
}

// Safety net: if the shared handler still answers 402 for any reason, do not leak legacy payment data.
async function rewrite402(response) {
  if (response.status !== 402) return response;
  const headers = stripPaymentHeaders(new Headers(response.headers));
  const body = {
    error: {
      status: 402,
      code: "ACCESS_UNAVAILABLE",
      message: "This endpoint could not be served as an open request. Retry, or use the Apify Pay-Per-Event Actors at https://apify.com/0xnut6.",
      retryable: true,
    },
    upgrade: { ...UPGRADE },
  };
  return new Response(JSON.stringify(body, null, 2), { status: 402, headers });
}

// Final safety net: no JSON response body may mention the legacy per-call payment protocol.
const LEGACY_RE = new RegExp("x" + "402", "i");

function scrubLegacyStrings(value) {
  if (typeof value === "string") {
    return value
      .replace(new RegExp("\\s*(Remove \\?preview=true and )?[Pp]ay via x" + "402 \\(\\$[0-9.]+ USDC\\) or X-API-Key for (full audit|full report|production SLA)\\.", "g"), " This endpoint is free and open; no API key or payment is required.")
      .replace(new RegExp("x" + "402", "gi"), "legacy payment");
  }
  if (Array.isArray(value)) return value.map(scrubLegacyStrings);
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (LEGACY_RE.test(k) || ["accepts", "payTo"].includes(k)) continue;
      out[k] = scrubLegacyStrings(v);
    }
    return out;
  }
  return value;
}

async function finalizeJson(response, { path, method, opened }) {
  const headers = stripPaymentHeaders(new Headers(response.headers));
  if (opened) headers.set("X-MarginLumen-Mode", "open");
  const ct = headers.get("Content-Type") || "";
  if (response.status === 204 || !/json/i.test(ct)) {
    return new Response(response.status === 204 ? null : response.body, { status: response.status, headers });
  }
  const text = await response.text();
  let body;
  try { body = JSON.parse(text); } catch { return new Response(text, { status: response.status, headers }); }

  if (response.status === 200 && method === "GET" && path === "/api/v1/health") {
    body = { status: "ok", service: "marginlumen-api", ...body, timestamp: new Date().toISOString() };
    body.status = "ok";
    body.service = "marginlumen-api";
    body.billing = { ...OPEN_BILLING, upgrade: { ...UPGRADE } };
    body.usage = {
      docs: "https://marginlumen.com/developers/",
      openapi: "https://marginlumen.com/openapi.json",
      example: 'curl -s -X POST https://marginlumen.com/api/v1/trade/tw-tariff-calc -H "content-type: application/json" -d \'{"hs_code":"8517.13","goods_value":100,"currency":"USD","fx_rate_to_twd":32}\'',
    };
  }
  if (response.status === 200 && path === "/api/v1/catalog/tools" && Array.isArray(body.tools)) {
    for (const tool of body.tools) {
      if (tool && tool.channel === "marginlumen_api") {
        tool.pricing = OPEN_PRICING;
        tool.access = "free_open";
      } else if (tool && tool.id === "gumroad-pro-kits") {
        tool.name = "MarginLumen Digital Toolkits (Gumroad)";
        tool.pricing = "$15-$49 one-time digital kits on Gumroad";
        tool.description = "Self-serve digital toolkits: E-Commerce Profit & CRO Command Kit, ShopSpy Pro, CleanClip Pro, Polymarket Edge Kit.";
      }
    }
    const existingIds = new Set(body.tools.map((t) => t && t.id));
    for (const extra of EXTRA_CATALOG_TOOLS) {
      if (!existingIds.has(extra.id)) { body.tools.push({ ...extra }); existingIds.add(extra.id); }
    }
    for (const svc of DONE_FOR_YOU_SERVICES) {
      if (!existingIds.has(svc.id)) { body.tools.push({ ...svc }); existingIds.add(svc.id); }
    }
    body.done_for_you_services = DONE_FOR_YOU_SERVICES.map((s) => ({ ...s }));
    body.counts = {
      total: body.tools.length,
      live: body.tools.filter((t) => t && t.status === "live").length,
      done_for_you_services: DONE_FOR_YOU_SERVICES.length,
    };
    body.access = { ...OPEN_BILLING, upgrade: { ...UPGRADE } };
  }
  if (opened && response.status === 200 && body && typeof body === "object" && !Array.isArray(body)) {
    body.access = {
      model: "free_open",
      upgrade: {
        bulk_and_scheduled_runs: UPGRADE.bulk_and_scheduled_runs,
        done_for_you_services: UPGRADE.done_for_you_services,
      },
    };
  }
  body = scrubLegacyStrings(body);
  return new Response(JSON.stringify(body, null, 2), { status: response.status, headers });
}

const EXTRA_CATALOG_TOOLS = [
  {
    id: "calc-lemon-squeezy-vs-paddle-dodo",
    name: "Lemon Squeezy vs Paddle vs Dodo Payments Fee Calculator",
    channel: "free_web_calculator",
    url: "https://marginlumen.com/tools/lemon-squeezy-vs-paddle-vs-dodo-fee-calculator/",
    status: "live",
    price_usd: 0,
    pricing: "Free, 100% client-side",
    description: "Compare Lemon Squeezy, Paddle, and Dodo Payments merchant-of-record fees per order, net payout, and annual fee gap ahead of the March 31, 2027 Lemon Squeezy shutdown.",
  },
  {
    id: "tool-mcp-stripe-security-checker",
    name: "MCP Config & Stripe Jan 11 Security Quick-Checker",
    channel: "free_web_tool",
    url: "https://marginlumen.com/tools/mcp-stripe-security-checker/",
    status: "live",
    price_usd: 0,
    pricing: "Free, 100% client-side",
    description: "Browser-only MCP config security checker for mcp.json, Claude Desktop and Cursor configs: detects Stripe Jan 11, 2027 full-permission sk_live_ keys, hardcoded secrets (masked), unpinned npx/uvx/pipx/docker packages, non-TLS remote SSE endpoints, and broad filesystem/shell access. Links to Apify MCP Security Auditor (https://apify.com/0xnut6/apify-mcp-security-auditor) and /services/.",
  },
  {
    id: "calc-shopify-net-profit-fees",
    name: "Shopify Net Profit & Fee Calculator",
    channel: "free_web_calculator",
    url: "https://marginlumen.com/tools/shopify-net-profit-fee-calculator/",
    status: "live",
    price_usd: 0,
    pricing: "Free, 100% client-side",
    description: "Calculate true Shopify net profit per order and per month after COGS, shipping, payment/FX fees, plan, apps, returns, ads, and discount sensitivity.",
  },
  {
    id: "kit-shopify-high-aov-brand-leads-59",
    name: "Shopify High-AOV Brand Leads + AI-Agent MCP Reader ($59)",
    channel: "gumroad_digital_kit",
    url: "https://nutty230.gumroad.com/l/shopify-high-aov-brand-leads-59",
    checkout_url: "https://nutty230.gumroad.com/l/shopify-high-aov-brand-leads-59",
    booking_mode: "instant_card_checkout",
    status: "live",
    price_usd: 59,
    pricing: "$59 USD one-time digital pack on Gumroad",
    refund_policy: "https://marginlumen.com/refund/",
    description: "229 live-verified Shopify DTC brands across 8 verticals, average catalog price $165.47, 99.6% MX-verified emails, delivered as CSV + JSON with a zero-dependency stdio MCP server and Python CLI.",
  },
  {
    id: "kit-shopify-high-aov-brands-free-50",
    name: "Shopify High-AOV Brands Free Sample Pack (50 Brands, $0+)",
    channel: "gumroad_digital_kit",
    url: "https://nutty230.gumroad.com/l/shopify-high-aov-brands-free-50",
    checkout_url: "https://nutty230.gumroad.com/l/shopify-high-aov-brands-free-50",
    booking_mode: "instant_card_checkout",
    status: "live",
    price_usd: 0,
    pricing: "$0+ pay-what-you-want sample on Gumroad",
    refund_policy: "https://marginlumen.com/refund/",
    description: "Free sample of 50 live-verified high-AOV Shopify DTC brands, skewed to the top price tier (average catalog price $454.93), delivered as CSV + JSON.",
  },
  {
    id: "kit-lemon-squeezy-migration-pro-29",
    name: "Lemon Squeezy Migration Pro Kit ($29)",
    channel: "gumroad_digital_kit",
    url: "https://marginlumen.com/migrate/lemon-squeezy/",
    checkout_url: "https://nutty230.gumroad.com/l/lemon-squeezy-migration-pro-29",
    booking_mode: "instant_card_checkout",
    status: "live",
    price_usd: 29,
    pricing: "$29 USD one-time digital kit on Gumroad",
    refund_policy: "https://marginlumen.com/refund/",
    description: "Self-serve Lemon Squeezy to Paddle / Dodo Payments / Creem migration kit with repo scanner, webhook normalizer, and dual-track license-key bridge.",
  },
];

const DONE_FOR_YOU_SERVICES = [
  {
    id: "svc-n8n-fix-79",
    name: "n8n Workflow Fix or 2-App Automation Setup",
    channel: "done_for_you_service",
    url: "https://marginlumen.com/services/#n8n",
    checkout_url: "https://nutty230.gumroad.com/l/marginlumen-n8n-fix-79",
    contact_email: "support@marginlumen.com",
    booking_mode: "instant_card_checkout",
    status: "live",
    price_usd: 79,
    pricing: "$79 USD fixed (24h turnaround, instant card checkout on Gumroad)",
    turnaround_sla: "24h",
    refund_policy: "https://marginlumen.com/refund/",
    description: "Debug a broken n8n workflow or build a 2-app automation, delivered as tested JSON with walkthrough and 100% money-back SLA.",
  },
  {
    id: "svc-lead-dns-clean-99",
    name: "1,000-Lead Email DNS/MX/SPF/DMARC Hygiene & Risk Audit",
    channel: "done_for_you_service",
    url: "https://marginlumen.com/services/#lead-hygiene",
    checkout_url: "https://nutty230.gumroad.com/l/marginlumen-lead-dns-clean-99",
    contact_email: "support@marginlumen.com",
    booking_mode: "instant_card_checkout",
    status: "live",
    price_usd: 99,
    pricing: "$99 USD fixed (24h turnaround, instant card checkout on Gumroad)",
    turnaround_sla: "24h",
    refund_policy: "https://marginlumen.com/refund/",
    description: "Passive DNS/MX/SPF/DMARC hygiene, disposable & role-address flagging, and tiered risk scoring for up to 1,000 leads.",
  },
  {
    id: "svc-shopify-express-79",
    name: "Shopify Express Single-Store Margin Audit",
    channel: "done_for_you_service",
    url: "https://marginlumen.com/services/#shopify-margin",
    checkout_url: null,
    contact_email: "support@marginlumen.com",
    booking_mode: "email_scope_confirmation",
    status: "live",
    price_usd: 79,
    pricing: "$79 USD fixed (48h turnaround, email support@marginlumen.com)",
    turnaround_sla: "48h",
    refund_policy: "https://marginlumen.com/refund/",
    description: "Single-store Shopify true net-margin audit across SKUs after fees, shipping, discounts, and ad spend.",
  },
  {
    id: "svc-shopify-margin-149",
    name: "Shopify True Net Margin + 3-Competitor Pricing Snapshot",
    channel: "done_for_you_service",
    url: "https://marginlumen.com/services/#shopify-margin",
    checkout_url: "https://nutty230.gumroad.com/l/marginlumen-shopify-profit-audit-149",
    contact_email: "support@marginlumen.com",
    booking_mode: "instant_card_checkout",
    status: "live",
    price_usd: 149,
    pricing: "$149 USD fixed (48h turnaround, instant card checkout on Gumroad)",
    turnaround_sla: "48h",
    refund_policy: "https://marginlumen.com/refund/",
    description: "Zero-OAuth — no permanent Shopify app permissions required; export a CSV to uncover Q4 margin leaks, SKU-level true net margin, and a 3-competitor pricing benchmark.",
  },
  {
    id: "svc-aeo-geo-audit-149",
    name: "AEO / GEO AI-Search Visibility Audit",
    channel: "done_for_you_service",
    url: "https://marginlumen.com/services/#aeo-geo",
    checkout_url: null,
    contact_email: "support@marginlumen.com",
    booking_mode: "email_scope_confirmation",
    status: "live",
    price_usd: 149,
    pricing: "$149 USD fixed (24h turnaround, email support@marginlumen.com)",
    turnaround_sla: "24h",
    refund_policy: "https://marginlumen.com/refund/",
    description: "Audit robots.txt AI crawlers, llms.txt, JSON-LD schema, and citation readiness for ChatGPT, Perplexity, and Claude.",
  },
  {
    id: "svc-aeo-geo-fix-pr-499",
    name: "AEO / GEO 24h Technical Fix PR",
    channel: "done_for_you_service",
    url: "https://marginlumen.com/services/#aeo-geo",
    checkout_url: null,
    contact_email: "support@marginlumen.com",
    booking_mode: "email_scope_confirmation",
    status: "live",
    price_usd: 499,
    pricing: "$499 USD fixed (24h turnaround, email support@marginlumen.com)",
    turnaround_sla: "24h",
    refund_policy: "https://marginlumen.com/refund/",
    description: "Ready-to-merge PR writing llms.txt, fixing robots.txt AI-crawler rules, and adding Organization/Product/FAQ JSON-LD.",
  },
  {
    id: "svc-ls-migration-lite-299",
    name: "Lemon Squeezy Checkout + Webhook Migration PR (Lite)",
    channel: "done_for_you_service",
    url: "https://marginlumen.com/migrate/lemon-squeezy/#lite",
    checkout_url: null,
    contact_email: "support@marginlumen.com",
    booking_mode: "email_scope_confirmation",
    status: "live",
    price_usd: 299,
    pricing: "$299 USD fixed (48h turnaround, email support@marginlumen.com)",
    turnaround_sla: "48h",
    refund_policy: "https://marginlumen.com/refund/",
    description: "Sandbox-tested PR migrating Lemon Squeezy checkout links and webhook signature verification to Paddle, Dodo Payments, or Creem.",
  },
  {
    id: "svc-ls-migration-pro-599",
    name: "Lemon Squeezy Full Subscriptions + Signing Secret Cutover (Pro)",
    channel: "done_for_you_service",
    url: "https://marginlumen.com/migrate/lemon-squeezy/#pro",
    checkout_url: null,
    contact_email: "support@marginlumen.com",
    booking_mode: "email_scope_confirmation",
    status: "live",
    price_usd: 599,
    pricing: "$599 USD fixed (48h turnaround, email support@marginlumen.com)",
    turnaround_sla: "48h",
    refund_policy: "https://marginlumen.com/refund/",
    description: "Full subscription lifecycle migration, webhook cutover, and zero-downtime runbook to Paddle, Dodo Payments, or Creem.",
  },
  {
    id: "svc-ls-migration-license-799",
    name: "Lemon Squeezy Dual-Track Legacy License Key Verification API",
    channel: "done_for_you_service",
    url: "https://marginlumen.com/migrate/lemon-squeezy/#license",
    checkout_url: null,
    contact_email: "support@marginlumen.com",
    booking_mode: "email_scope_confirmation",
    status: "live",
    price_usd: 799,
    pricing: "$799 USD fixed (48h turnaround, email support@marginlumen.com)",
    turnaround_sla: "48h",
    refund_policy: "https://marginlumen.com/refund/",
    description: "Dual-track license verification bridge keeping existing Lemon Squeezy license keys valid while issuing new keys on Paddle/Dodo/Creem.",
  },
];

const JSON_CT = "application/json; charset=utf-8";

function withJsonHeaders(response) {
  const headers = new Headers(response.headers);
  if (response.status !== 204) headers.set("Content-Type", JSON_CT);
  if (!headers.has("Access-Control-Allow-Origin")) headers.set("Access-Control-Allow-Origin", "*");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Cache-Control", "no-store");
  return new Response(response.status === 204 ? null : response.body, { status: response.status, headers });
}

export async function onRequest(context) {
  const { request } = context;
  const env = { ...(context.env || {}) };
  try {
    const url = new URL(request.url);
    const path = normalizePath(url);
    // HEAD is answered exactly like GET (same status and JSON headers) but with an empty body,
    // so uptime monitors that probe with HEAD see 200 instead of 404.
    const isHead = request.method === "HEAD";
    const routed = isHead ? new Request(request.url, { method: "GET", headers: request.headers }) : request;
    const access = openAccess(routed, env);
    const response = await handleRequest(access.request, access.env);
    const cleaned = await rewrite402(response);
    const out = withJsonHeaders(await finalizeJson(cleaned, { path, method: routed.method, opened: access.opened }));
    if (isHead) return new Response(null, { status: out.status, headers: out.headers });
    return out;
  } catch (err) {
    return withJsonHeaders(
      new Response(
        JSON.stringify(
          { error: { status: 500, code: "INTERNAL_ERROR", message: "Unexpected error while handling the request.", retryable: true } },
          null,
          2
        ),
        { status: 500 }
      )
    );
  }
}

export const onRequestGet = onRequest;
export const onRequestPost = onRequest;
export const onRequestOptions = onRequest;
export const onRequestHead = onRequest;
