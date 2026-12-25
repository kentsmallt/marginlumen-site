// Cloudflare Pages Function: /api/v1/* (and /api/v1)
// Wraps the tested shared API handler (functions/_lib/*, byte-identical copies of the tested worker sources)
// so every /api/v1/* response is real JSON, never the SPA HTML fallback.
// Pages passes context.env (vars/secrets: API_KEYS_CSV, GUMROAD_PRODUCT_IDS, ...).
import { handleRequest } from "../../_lib/index.mjs";


// Billing contract: Gumroad license key sent as X-API-Key, free ?preview=true, or Apify Pay-Per-Event.
// Legacy per-call payment fields and notices from the shared handler (legacy payment version fields,
// accepts, PAYMENT-REQUIRED headers, preview notices mentioning per-call crypto payment)
// are removed here so every JSON response matches openapi.json and /developers/.
const LICENSE_BILLING = {
  primary: "gumroad_license_key",
  header: "X-API-Key",
  developers: "https://marginlumen.com/developers/",
  kits: {
    secretsweep_ci_kit: "https://nutty230.gumroad.com/l/secretsweep-ci-kit",
    ai_devsecops_pro_bundle: "https://nutty230.gumroad.com/l/ai-devsecops-pro-bundle",
  },
  apify_pay_per_event: "https://apify.com/0xnut6",
  free_preview_hint: "Append ?preview=true for a free redacted schema preview.",
};

const LICENSE_PRICING = "Gumroad license key as X-API-Key (one-time kit purchase); free ?preview=true; or Apify Pay-Per-Event";

function stripLegacyPaymentHeaders(headers) {
  for (const name of ["PAYMENT-REQUIRED", "X-PAYMENT-REQUIRED", "PAYMENT-RESPONSE", "X-PAYMENT-RESPONSE"]) headers.delete(name);
  const expose = headers.get("Access-Control-Expose-Headers");
  if (expose) {
    const kept = expose.split(",").map((s) => s.trim()).filter((s) => s && !/payment/i.test(s));
    if (kept.length) headers.set("Access-Control-Expose-Headers", kept.join(", "));
    else headers.delete("Access-Control-Expose-Headers");
  }
  return headers;
}

async function rewriteLicense402(response) {
  if (response.status !== 402) return response;
  let old = {};
  try { old = await response.json(); } catch { old = {}; }
  const reason = typeof old.error === "string" ? old.error : "";
  const invalid = /invalid/i.test(reason);
  const resource = old.resource && typeof old.resource === "object" ? old.resource : undefined;
  const body = {
    status: 402,
    code: invalid ? "INVALID_API_KEY" : "API_KEY_REQUIRED",
    error: invalid
      ? "Invalid X-API-Key. Send a Gumroad license key from a MarginLumen kit purchase in the X-API-Key header, or append ?preview=true for a free preview. See https://marginlumen.com/developers/."
      : "API key required. Buy a MarginLumen kit on Gumroad and send its license key in the X-API-Key header, or append ?preview=true for a free preview. See https://marginlumen.com/developers/.",
    ...(resource ? { resource } : {}),
    billing: { ...LICENSE_BILLING },
    alternatives: {
      api_key_header: "X-API-Key",
      gumroad_license_key: "Send the license key from a Gumroad kit purchase as X-API-Key.",
      gumroad_kits: "https://nutty230.gumroad.com/",
      apify_actors: "https://apify.com/0xnut6",
      developers: "https://marginlumen.com/developers/",
      free_preview_hint: "Append ?preview=true for a free redacted schema preview.",
    },
  };
  const headers = stripLegacyPaymentHeaders(new Headers(response.headers));
  headers.set("WWW-Authenticate", 'ApiKey realm="marginlumen", header="X-API-Key"');
  return new Response(JSON.stringify(body, null, 2), { status: 402, headers });
}

// Health and catalog: replace legacy billing metadata with the license-key model.
async function rewriteDiscoveryBilling(response, path) {
  if (response.status !== 200) return response;
  if (path !== "/api/v1/health" && path !== "/api/v1/catalog/tools") return response;
  let body;
  try { body = await response.json(); } catch { return response; }
  if (path === "/api/v1/health") {
    body.billing = {
      primary: "gumroad_license_key",
      api_key_header: "X-API-Key",
      free_preview: "?preview=true",
      apify_pay_per_event: "https://apify.com/0xnut6",
      developers: "https://marginlumen.com/developers/",
    };
  }
  if (path === "/api/v1/catalog/tools" && Array.isArray(body.tools)) {
    for (const tool of body.tools) {
      if (tool && typeof tool.pricing === "string" && LEGACY_RE.test(tool.pricing)) tool.pricing = LICENSE_PRICING;
    }
  }
  return new Response(JSON.stringify(body, null, 2), { status: 200, headers: new Headers(response.headers) });
}

// Final safety net: no JSON response body may mention the legacy per-call payment protocol.
const LEGACY_RE = new RegExp("x" + "402", "i");
const LEGACY_PAY_RE = new RegExp("Pay via x" + "402 \\(\\$[0-9.]+ USDC\\) or X-API-Key", "gi");

function scrubLegacyStrings(value) {
  if (typeof value === "string") {
    const replaced = value.replace(LEGACY_PAY_RE, (m, off) => (/\.\s*$/.test(value.slice(0, off)) ? "Use" : "use") + " a Gumroad license key in the X-API-Key header");
    return LEGACY_RE.test(replaced) ? replaced.replace(new RegExp("x" + "402", "gi"), "license-key billing") : replaced;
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

async function scrubLegacyBody(response) {
  const ct = response.headers.get("Content-Type") || "";
  if (!/json/i.test(ct) || response.status === 204) return response;
  const text = await response.text();
  if (!LEGACY_RE.test(text)) return new Response(text, { status: response.status, headers: new Headers(response.headers) });
  let body;
  try { body = JSON.parse(text); } catch { return new Response(text, { status: response.status, headers: new Headers(response.headers) }); }
  return new Response(JSON.stringify(scrubLegacyStrings(body), null, 2), { status: response.status, headers: new Headers(response.headers) });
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
    const response = await handleRequest(request, env);
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    // Health: identify the Pages API service and add a response timestamp.
    if (request.method === "GET" && path === "/api/v1/health" && response.status === 200) {
      const body = await response.json();
      const payload = {
        status: "ok",
        service: "marginlumen-api",
        ...body,
        timestamp: new Date().toISOString(),
      };
      payload.status = "ok";
      payload.service = "marginlumen-api";
      const headers = new Headers(response.headers);
      const health = new Response(JSON.stringify(payload, null, 2), { status: 200, headers });
      return withJsonHeaders(await scrubLegacyBody(await rewriteDiscoveryBilling(health, path)));
    }
    const cleaned = await rewriteDiscoveryBilling(await rewriteLicense402(response), path);
    return withJsonHeaders(await scrubLegacyBody(cleaned));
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
