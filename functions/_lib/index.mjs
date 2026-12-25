// MarginLumen Agent-First API Gateway (Cloudflare Worker)
// Implements marginlumen.com/openapi.json v1.0.0 + x402 v2/v1 USDC micro-billing + X-API-Key/Gumroad bypass
import { authorizeRequest, buildX402DiscoveryManifest, ROUTE_PRICING } from "./x402.mjs";
import { runTwTariffCalc } from "./tools/tariff.mjs";
import { runSecurityPostureAudit } from "./tools/security.mjs";
import { runShopifyAdaAudit } from "./tools/ada.mjs";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-API-Key, PAYMENT-SIGNATURE, X-PAYMENT",
  "Access-Control-Expose-Headers": "PAYMENT-REQUIRED, X-PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-Request-Id, X-MarginLumen-Mode",
};

function makeRequestId() {
  return "req_" + crypto.randomUUID().replace(/-/g, "").slice(0, 20);
}

function jsonResponse(payload, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(payload, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

function errorResponse(status, code, message, requestId, retryable = false) {
  return jsonResponse(
    { error: { status, code, message, request_id: requestId, retryable } },
    status,
    { "X-Request-Id": requestId }
  );
}

const CATALOG_TOOLS = [
  {
    id: "ml-tw-tariff-calc",
    name: "Taiwan 2026 Cross-Border Tariff & Landed-Cost API",
    channel: "marginlumen_api",
    url: "https://marginlumen.com/api/v1/trade/tw-tariff-calc",
    status: "live",
    pricing: "$0.005 USDC/call (x402) or X-API-Key",
    description: "Deterministic Taiwan Customs Act Art. 29/49 CIF, de minimis, duty, commodity tax, 5% VAT and margin JSON.",
  },
  {
    id: "ml-security-posture-audit",
    name: "Passive Security Posture & MCP Config Auditor API",
    channel: "marginlumen_api",
    url: "https://marginlumen.com/api/v1/security/posture-audit",
    status: "live",
    pricing: "$0.01 USDC/call (x402) or X-API-Key",
    description: "Read-only HTTPS header, CORS, secret-leak and MCP config risk scoring (0-100) with SSRF guard.",
  },
  {
    id: "ml-shopify-ada-audit",
    name: "Shopify WCAG 2.1 AA & Overlay Audit API",
    channel: "marginlumen_api",
    url: "https://marginlumen.com/api/v1/ecommerce/shopify-ada-audit",
    status: "live",
    pricing: "$0.01 USDC/call (x402) or X-API-Key",
    description: "Passive Shopify storefront accessibility & overlay scanner with ready-to-paste Liquid fix snippets.",
  },
  {
    id: "apify-0xnut6-suite",
    name: "MarginLumen 5 Pay-Per-Event Apify Actors",
    channel: "apify_actor",
    url: "https://apify.com/0xnut6",
    status: "live",
    pricing: "Apify Pay-Per-Event",
    description: "Full headless & bulk Apify Store Actors for AI agents, n8n and Make workflows.",
  },
  {
    id: "gumroad-pro-kits",
    name: "MarginLumen & Quant Pro Kits (Gumroad)",
    channel: "gumroad_kit",
    url: "https://nutty230.gumroad.com/",
    status: "live",
    pricing: "$15-$49 one-time (license key unlocks X-API-Key)",
    description: "ShopSpy Pro, CleanClip Pro, Polymarket Edge Kit, MTF Regime MACD+ADX Suite.",
  },
];

export async function handleRequest(request, env = {}, { fetchImpl = fetch } = {}) {
  const requestId = makeRequestId();
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: { ...CORS_HEADERS, "X-Request-Id": requestId } });
  }

  // Free discovery endpoints
  if (request.method === "GET" && path === "/api/v1/health") {
    return jsonResponse(
      {
        status: "ok",
        service: env.SERVICE_NAME || "marginlumen-agent-gateway",
        version: env.SERVICE_VERSION || "1.0.0",
        schema_versions: {
          security_posture_audit: "1.0.0",
          shopify_ada_audit: "1.0.0",
          tw_tariff_calc: "1.0.0",
        },
        endpoints: [
          "/api/v1/security/posture-audit",
          "/api/v1/ecommerce/shopify-ada-audit",
          "/api/v1/trade/tw-tariff-calc",
          "/api/v1/catalog/tools",
        ],
        billing: {
          x402_version: 2,
          discovery: "https://marginlumen.com/.well-known/x402.json",
          api_key_header: "X-API-Key",
        },
      },
      200,
      { "X-Request-Id": requestId }
    );
  }

  if (request.method === "GET" && path === "/api/v1/catalog/tools") {
    return jsonResponse(
      {
        schema_version: "1.0.0",
        generated_for: "autonomous-ai-agents",
        counts: { total: CATALOG_TOOLS.length, live: CATALOG_TOOLS.filter((t) => t.status === "live").length },
        tools: CATALOG_TOOLS,
      },
      200,
      { "X-Request-Id": requestId }
    );
  }

  if (request.method === "GET" && path === "/.well-known/x402.json") {
    return jsonResponse(buildX402DiscoveryManifest(env), 200, { "X-Request-Id": requestId });
  }

  // Paid POST endpoints
  if (ROUTE_PRICING[path]) {
    if (request.method !== "POST") {
      return errorResponse(405, "METHOD_NOT_ALLOWED", `Use POST for ${path}.`, requestId);
    }

    const auth = await authorizeRequest(request, path, env, fetchImpl);
    if (!auth.authorized) {
      const headers = new Headers(auth.response.headers);
      for (const [k, v] of Object.entries(CORS_HEADERS)) headers.set(k, v);
      headers.set("X-Request-Id", requestId);
      return new Response(auth.response.body, { status: auth.response.status, headers });
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return errorResponse(400, "INVALID_JSON", "Request body must be valid JSON.", requestId);
    }

    const isPreview = auth.mode === "preview";
    let outcome;
    if (path === "/api/v1/trade/tw-tariff-calc") {
      outcome = runTwTariffCalc(body, { preview: isPreview });
    } else if (path === "/api/v1/security/posture-audit") {
      outcome = await runSecurityPostureAudit(body, { fetchImpl, preview: isPreview });
    } else if (path === "/api/v1/ecommerce/shopify-ada-audit") {
      outcome = await runShopifyAdaAudit(body, { fetchImpl, preview: isPreview });
    }

    if (outcome?.error) {
      return errorResponse(outcome.error.status, outcome.error.code, outcome.error.message, requestId);
    }

    const extraHeaders = {
      "X-Request-Id": requestId,
      "X-MarginLumen-Mode": auth.mode,
    };
    if (auth.settlementHeader) {
      extraHeaders["PAYMENT-RESPONSE"] = auth.settlementHeader;
    }
    return jsonResponse(outcome.data, 200, extraHeaders);
  }

  return errorResponse(404, "NOT_FOUND", `Unknown route: ${path}. See https://marginlumen.com/openapi.json`, requestId);
}

export default {
  fetch(request, env) {
    return handleRequest(request, env);
  },
};
