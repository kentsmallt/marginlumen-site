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
      }
    }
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
