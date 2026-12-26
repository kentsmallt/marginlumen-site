// Dedicated test for the Cloudflare Pages Function functions/api/v1/[[path]].js
// Invokes onRequest(context) directly. No network: outbound fetches are stubbed.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.resolve(HERE, "..");
const WORKER_SRC = "/workspace/money-swarm/bounty-hunt/marginlumen-x402-worker/src";
const FN = path.join(SITE, "functions", "api", "v1", "[[path]].js");
const mod = await import(pathToFileURL(FN).href);

const ENV = {
  X402_PAY_TO_BASE: "0x1111111111111111111111111111111111111111",
  API_KEYS_CSV: "ml_test_key_123",
};

function ctx(url, init = {}, env = ENV) {
  return { request: new Request(url, init), env, params: {}, next: async () => new Response("static", { status: 200 }) };
}

async function call(url, init, env) {
  const res = await mod.onRequest(ctx(url, init, env));
  return res;
}

async function expectJson(res, status) {
  assert.equal(res.status, status);
  if (status !== 204) {
    assert.equal(res.headers.get("Content-Type"), "application/json; charset=utf-8");
    assert.equal(res.headers.get("Access-Control-Allow-Origin"), "*");
    const text = await res.text();
    assert.ok(!/^\s*</.test(text), "response must not be SPA HTML");
    return JSON.parse(text);
  }
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), "*");
  return null;
}

const post = (body, headers = {}) => ({
  method: "POST",
  headers: { "Content-Type": "application/json", ...headers },
  body: typeof body === "string" ? body : JSON.stringify(body),
});

test("functions/_lib copies are byte-identical to the tested x402 worker sources", () => {
  const rels = ["index.mjs", "x402.mjs", "ssrf.mjs", "tools/tariff.mjs", "tools/security.mjs", "tools/ada.mjs"];
  for (const rel of rels) {
    assert.deepEqual(
      fs.readFileSync(path.join(SITE, "functions", "_lib", rel)),
      fs.readFileSync(path.join(WORKER_SRC, rel)),
      rel
    );
  }
});

test("GET /api/v1/health -> 200 JSON with status ok, service marginlumen-api, endpoints, timestamp", async () => {
  const body = await expectJson(await call("https://marginlumen.com/api/v1/health"), 200);
  assert.equal(body.status, "ok");
  assert.equal(body.service, "marginlumen-api");
  assert.ok(Array.isArray(body.endpoints) && body.endpoints.includes("/api/v1/trade/tw-tariff-calc"));
  assert.ok(!Number.isNaN(Date.parse(body.timestamp)));
  assert.equal(body.billing.model, "free_open");
  assert.equal(body.billing.payment_required, false);
  assert.equal(body.billing.authentication, "none");
  assert.equal(body.billing.upgrade.done_for_you_services, "https://marginlumen.com/services/");
  assert.equal(JSON.stringify(body).toLowerCase().includes("x402"), false, "health must not advertise x402");
});

test("GET /api/v1/health ignores env SERVICE_NAME override for service identity", async () => {
  const body = await expectJson(await call("https://marginlumen.com/api/v1/health", {}, { SERVICE_NAME: "marginlumen-agent-gateway" }), 200);
  assert.equal(body.service, "marginlumen-api");
});

test("GET /api/v1/catalog/tools -> 200 JSON catalog", async () => {
  const body = await expectJson(await call("https://marginlumen.com/api/v1/catalog/tools"), 200);
  assert.equal(body.schema_version, "1.0.0");
  assert.ok(body.tools.length >= 5);
  assert.ok(body.tools.some((t) => t.id === "ml-tw-tariff-calc"));
});

function assertNoLegacyPaymentFields(value, where) {
  const text = JSON.stringify(value);
  assert.equal(/x402/i.test(text), false, where + " must contain 0 x402 fields");
  const walk = (v) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (v && typeof v === "object") {
      for (const [k, child] of Object.entries(v)) {
        assert.ok(!["x402Version", "accepts", "payTo", "PAYMENT-REQUIRED"].includes(k), `${where} legacy field ${k}`);
        walk(child);
      }
    }
  };
  walk(value);
}

const TARIFF_BODY = { hs_code: "8517.13", goods_value: 100, currency: "USD", fx_rate_to_twd: 32, international_freight: 10, duty_rate_pct: 10, selling_price_twd: 6000 };

test("POST tool endpoints without any key -> 200 full deterministic JSON (free/open, 0 x402 fields, no payment headers)", async () => {
  for (const h of ["PAYMENT-REQUIRED", "X-PAYMENT-REQUIRED", "PAYMENT-RESPONSE", "X-PAYMENT-RESPONSE"]) {
    // checked per response below
  }
  const res = await call("https://marginlumen.com/api/v1/trade/tw-tariff-calc", post(TARIFF_BODY));
  for (const h of ["PAYMENT-REQUIRED", "X-PAYMENT-REQUIRED", "PAYMENT-RESPONSE", "X-PAYMENT-RESPONSE"]) {
    assert.equal(res.headers.get(h), null, `open tariff must not send ${h}`);
  }
  assert.doesNotMatch(res.headers.get("Access-Control-Expose-Headers") || "", /payment/i);
  assert.equal(res.headers.get("X-MarginLumen-Mode"), "open");
  const body = await expectJson(res, 200);
  assert.equal(body.landed_cost_twd, 4065.6);
  assert.equal(body.access.model, "free_open");
  assert.equal(body.access.upgrade.done_for_you_services, "https://marginlumen.com/services/");
  assertNoLegacyPaymentFields(body, "open tariff");

  const sec = await expectJson(
    await call(
      "https://marginlumen.com/api/v1/security/posture-audit",
      post({ target_name: "fixture-mcp", authorization_confirmed: true, mcp_config: { server: "http://remote-mcp.example.com", apiKey: "AKIAIOSFODNN7EXAMPLE" } })
    ),
    200
  );
  assert.equal(sec.schema_version, "1.0.0");
  assert.equal(sec.preview_notice, undefined, "open call must return the full report, not the preview");
  assertNoLegacyPaymentFields(sec, "open security");

  const sampleHtml = '<!doctype html><html><head><meta name="viewport" content="width=device-width, user-scalable=no"><script src="https://cdn.shopify.com/s/files/1/theme.js"></script></head><body><img src="/shoe.jpg"></body></html>';
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response(sampleHtml, { status: 200, headers: { "Content-Type": "text/html" } });
  try {
    const ada = await expectJson(
      await call("https://marginlumen.com/api/v1/ecommerce/shopify-ada-audit", post({ url: "https://demo-store.example.com/" })),
      200
    );
    assert.equal(ada.preview_notice, undefined);
    assertNoLegacyPaymentFields(ada, "open ada");
  } finally {
    globalThis.fetch = original;
  }
});

test("POST tool endpoint with an unknown X-API-Key -> still 200 (no key required)", async () => {
  const res = await call("https://marginlumen.com/api/v1/trade/tw-tariff-calc", post(TARIFF_BODY, { "X-API-Key": "not-a-real-key" }));
  assert.equal(res.headers.get("PAYMENT-REQUIRED"), null);
  const body = await expectJson(res, 200);
  assert.equal(body.landed_cost_twd, 4065.6);
  assertNoLegacyPaymentFields(body, "unknown key");
});

test("Legacy payment signature headers are ignored and never trigger an external facilitator call", async () => {
  const original = globalThis.fetch;
  let outbound = 0;
  globalThis.fetch = async () => { outbound++; throw new Error("no outbound calls expected"); };
  try {
    const body = await expectJson(
      await call("https://marginlumen.com/api/v1/trade/tw-tariff-calc", post(TARIFF_BODY, { "PAYMENT-SIGNATURE": "bm90LWpzb24=" })),
      200
    );
    assert.equal(body.landed_cost_twd, 4065.6);
    assert.equal(outbound, 0);
  } finally {
    globalThis.fetch = original;
  }
});

test("GET /api/v1/catalog/tools -> marginlumen_api tools priced as free open JSON (0 x402)", async () => {
  const body = await expectJson(await call("https://marginlumen.com/api/v1/catalog/tools"), 200);
  assertNoLegacyPaymentFields(body, "catalog");
  const apiTools = body.tools.filter((t) => t.channel === "marginlumen_api");
  assert.ok(apiTools.length >= 3);
  for (const t of apiTools) {
    assert.match(t.pricing, /^Free open JSON endpoint/);
    assert.equal(t.access, "free_open");
  }
  assert.equal(body.access.model, "free_open");
  assert.equal(body.access.upgrade.bulk_and_scheduled_runs, "https://apify.com/0xnut6");
});

test("POST /api/v1/trade/tw-tariff-calc with X-API-Key -> 200 deterministic JSON", async () => {
  const body = await expectJson(
    await call(
      "https://marginlumen.com/api/v1/trade/tw-tariff-calc",
      post(
        { hs_code: "8517.13", goods_value: 100, currency: "USD", fx_rate_to_twd: 32, international_freight: 10, duty_rate_pct: 10, selling_price_twd: 6000 },
        { "X-API-Key": "ml_test_key_123" }
      )
    ),
    200
  );
  assert.equal(body.customs_value_twd, 3520);
  assert.equal(body.charges_twd.import_duty_twd, 352);
  assert.equal(body.charges_twd.vat_5pct_twd, 193.6);
  assert.equal(body.landed_cost_twd, 4065.6);
});

test("POST /api/v1/trade/tw-tariff-calc?preview=true -> 200 free preview JSON; invalid JSON -> 400 JSON", async () => {
  const ok = await expectJson(
    await call("https://marginlumen.com/api/v1/trade/tw-tariff-calc?preview=true", post({ hs_code: "6109.10", goods_value: 50, currency: "USD", fx_rate_to_twd: 32, duty_rate_pct: 12, channel: "express", duty_free_releases_this_half_year: 2 })),
    200
  );
  assert.equal(ok.de_minimis.qualifies, true);
  const bad = await expectJson(await call("https://marginlumen.com/api/v1/trade/tw-tariff-calc?preview=true", post("{not json")), 400);
  assert.equal(bad.error.code, "INVALID_JSON");
});

test("POST /api/v1/security/posture-audit (mcp_config only, offline) -> 200 JSON; missing authorization -> 400; SSRF -> 400", async () => {
  const ok = await expectJson(
    await call(
      "https://marginlumen.com/api/v1/security/posture-audit",
      post({ target_name: "fixture-mcp", authorization_confirmed: true, mcp_config: { server: "http://remote-mcp.example.com", apiKey: "AKIAIOSFODNN7EXAMPLE" } }, { "X-API-Key": "ml_test_key_123" })
    ),
    200
  );
  assert.equal(ok.schema_version, "1.0.0");
  assert.ok(["WARN", "FAIL"].includes(ok.pass_fail), ok.pass_fail);
  assert.equal(ok.scorecard.secrets_clean, false);

  const noAuth = await expectJson(
    await call("https://marginlumen.com/api/v1/security/posture-audit?preview=true", post({ target_name: "demo", authorization_confirmed: false })),
    400
  );
  assert.equal(noAuth.error.code, "AUTHORIZATION_REQUIRED");

  const ssrf = await expectJson(
    await call("https://marginlumen.com/api/v1/security/posture-audit?preview=true", post({ target_name: "internal", url: "https://169.254.169.254/latest/meta-data", authorization_confirmed: true })),
    400
  );
  assert.equal(ssrf.error.code, "SSRF_BLOCKED");
});

test("POST /api/v1/ecommerce/shopify-ada-audit -> 200 JSON (stubbed storefront fetch, no network)", async () => {
  const sampleHtml = '<!doctype html><html><head><meta name="viewport" content="width=device-width, user-scalable=no"><script src="https://cdn.shopify.com/s/files/1/theme.js"></script><script src="https://acsbapp.com/apps/app/dist/js/app.js"></script></head><body><img src="/shoe.jpg"></body></html>';
  const original = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (u) => { seen.push(String(u)); return new Response(sampleHtml, { status: 200, headers: { "Content-Type": "text/html" } }); };
  try {
    const body = await expectJson(
      await call("https://marginlumen.com/api/v1/ecommerce/shopify-ada-audit", post({ url: "https://demo-store.example.com", include_fix_snippets: true }, { "X-API-Key": "ml_test_key_123" })),
      200
    );
    assert.equal(body.meta.schema_version, "1.0.0");
    assert.deepEqual(seen, ["https://demo-store.example.com/"]);
  } finally {
    globalThis.fetch = original;
  }
  const badUrl = await expectJson(
    await call("https://marginlumen.com/api/v1/ecommerce/shopify-ada-audit?preview=true", post({ url: "http://localhost/" })),
    400
  );
  assert.ok(badUrl.error.code);
});

test("GET on paid POST endpoints -> 405 JSON", async () => {
  for (const p of ["/api/v1/trade/tw-tariff-calc", "/api/v1/security/posture-audit", "/api/v1/ecommerce/shopify-ada-audit"]) {
    const body = await expectJson(await call("https://marginlumen.com" + p), 405);
    assert.equal(body.error.code, "METHOD_NOT_ALLOWED");
  }
});

test("OPTIONS preflight -> 204 with CORS headers", async () => {
  for (const p of ["/api/v1/health", "/api/v1/trade/tw-tariff-calc"]) {
    const res = await call("https://marginlumen.com" + p, { method: "OPTIONS", headers: { Origin: "https://agent.example", "Access-Control-Request-Method": "POST" } });
    await expectJson(res, 204);
    assert.match(res.headers.get("Access-Control-Allow-Methods"), /POST/);
    assert.match(res.headers.get("Access-Control-Allow-Headers"), /X-API-Key/);
  }
});

test("Unknown /api/v1 path -> 404 JSON", async () => {
  const body = await expectJson(await call("https://marginlumen.com/api/v1/does-not-exist"), 404);
  assert.equal(body.error.code, "NOT_FOUND");
  const body2 = await expectJson(await call("https://marginlumen.com/api/v1/trade/unknown", { method: "POST" }), 404);
  assert.equal(body2.error.code, "NOT_FOUND");
});

test("named method exports are wired to the same handler", () => {
  assert.equal(mod.onRequestGet, mod.onRequest);
  assert.equal(mod.onRequestPost, mod.onRequest);
  assert.equal(mod.onRequestOptions, mod.onRequest);
});

test("HEAD /api/v1/health -> 200 with JSON headers and empty body", async () => {
  const res = await call("https://marginlumen.com/api/v1/health", { method: "HEAD" });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Content-Type"), "application/json; charset=utf-8");
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), "*");
  assert.equal(await res.text(), "");
  const viaExport = await mod.onRequestHead(ctx("https://marginlumen.com/api/v1/health", { method: "HEAD" }));
  assert.equal(viaExport.status, 200);
  assert.equal(await viaExport.text(), "");
});

test("HEAD /api/v1/health/ (trailing slash) -> 200; HEAD unknown path -> 404 JSON headers, empty body", async () => {
  const ok = await call("https://marginlumen.com/api/v1/health/", { method: "HEAD" });
  assert.equal(ok.status, 200);
  const missing = await call("https://marginlumen.com/api/v1/does-not-exist", { method: "HEAD" });
  assert.equal(missing.status, 404);
  assert.match(missing.headers.get("Content-Type"), /application\/json/);
  assert.equal(await missing.text(), "");
});

test("HEAD /api/v1/catalog/tools -> 200 empty body", async () => {
  const res = await call("https://marginlumen.com/api/v1/catalog/tools", { method: "HEAD" });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "");
});

test("GET /api/v1/catalog/tools -> no stale X-API-Key/MTF copy and includes all done-for-you services", async () => {
  const body = await expectJson(await call("https://marginlumen.com/api/v1/catalog/tools"), 200);
  const raw = JSON.stringify(body);
  assert.equal(/X-API-Key/i.test(raw), false, "catalog must not advertise stale X-API-Key requirement");
  assert.equal(/MTF Regime/i.test(raw), false, "catalog must not list stale MTF Regime MACD+ADX Suite");
  assert.ok(Array.isArray(body.done_for_you_services), "done_for_you_services array must be present");
  assert.ok(body.done_for_you_services.length >= 8, "all live services must be synced into catalog");
  const n8n = body.done_for_you_services.find((s) => s.id === "svc-n8n-fix-79");
  const lead = body.done_for_you_services.find((s) => s.id === "svc-lead-dns-clean-99");
  assert.equal(n8n?.checkout_url, "https://nutty230.gumroad.com/l/marginlumen-n8n-fix-79");
  assert.equal(lead?.checkout_url, "https://nutty230.gumroad.com/l/marginlumen-lead-dns-clean-99");
  const mcpChecker = body.tools.find((t) => t.id === "tool-mcp-stripe-security-checker");
  assert.equal(mcpChecker?.url, "https://marginlumen.com/tools/mcp-stripe-security-checker/");
  assert.equal(mcpChecker?.price_usd, 0);
  const leads59 = body.tools.find((t) => t.id === "kit-shopify-high-aov-brand-leads-59");
  assert.equal(leads59?.checkout_url, "https://nutty230.gumroad.com/l/shopify-high-aov-brand-leads-59");
  assert.equal(leads59?.price_usd, 59);
  const leadsFree = body.tools.find((t) => t.id === "kit-shopify-high-aov-brands-free-50");
  assert.equal(leadsFree?.checkout_url, "https://nutty230.gumroad.com/l/shopify-high-aov-brands-free-50");
  assert.equal(leadsFree?.price_usd, 0);
});
