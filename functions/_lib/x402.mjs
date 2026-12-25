// Dual-protocol x402 v2 (PAYMENT-REQUIRED / PAYMENT-SIGNATURE headers) + v1 JSON body
// Plus X-API-Key (prepaid / Gumroad license key) bypass and free ?preview=true sandbox mode.

export const ROUTE_PRICING = {
  "/api/v1/trade/tw-tariff-calc": {
    amountUsd: 0.005,
    atomicUsdc: "5000", // 6 decimals
    description: "Taiwan 2026 Cross-Border Tariff, De Minimis & Landed-Cost Calculator (deterministic JSON)",
  },
  "/api/v1/security/posture-audit": {
    amountUsd: 0.01,
    atomicUsdc: "10000",
    description: "Passive Security Posture Pre-Check for SaaS, Domains & MCP Configs (JSON Schema v1.0.0)",
  },
  "/api/v1/ecommerce/shopify-ada-audit": {
    amountUsd: 0.01,
    atomicUsdc: "10000",
    description: "Shopify WCAG 2.1 AA Accessibility & Overlay Audit with Liquid Fix Snippets",
  },
};

function toBase64(str) {
  if (typeof btoa === "function") {
    const bytes = new TextEncoder().encode(str);
    let bin = "";
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin);
  }
  return Buffer.from(str, "utf8").toString("base64");
}

function fromBase64(b64) {
  if (typeof atob === "function") {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }
  return Buffer.from(b64, "base64").toString("utf8");
}

export function buildAccepts(routePath, resourceUrl, env = {}) {
  const price = ROUTE_PRICING[routePath];
  if (!price) return [];
  const accepts = [];
  const payToBase = env.X402_PAY_TO_BASE || "0x0000000000000000000000000000000000000000";
  const payToSol = env.X402_PAY_TO_SOLANA || "";

  accepts.push({
    scheme: "exact",
    network: env.X402_NETWORK_BASE || "eip155:8453",
    maxAmountRequired: price.atomicUsdc,
    amount: price.atomicUsdc,
    resource: resourceUrl,
    description: price.description,
    mimeType: "application/json",
    payTo: payToBase,
    maxTimeoutSeconds: 60,
    asset: env.X402_ASSET_BASE_USDC || "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    extra: { name: "USD Coin", version: "2", priceUsd: price.amountUsd },
  });

  if (payToSol) {
    accepts.push({
      scheme: "exact",
      network: env.X402_NETWORK_SOLANA || "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
      maxAmountRequired: price.atomicUsdc,
      amount: price.atomicUsdc,
      resource: resourceUrl,
      description: price.description,
      mimeType: "application/json",
      payTo: payToSol,
      maxTimeoutSeconds: 60,
      asset: env.X402_ASSET_SOLANA_USDC || "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      extra: { name: "USD Coin", priceUsd: price.amountUsd },
    });
  }
  return accepts;
}

export function build402Response(routePath, resourceUrl, env = {}, reason = "Payment required to execute this MarginLumen API endpoint.") {
  const accepts = buildAccepts(routePath, resourceUrl, env);
  const price = ROUTE_PRICING[routePath];
  const payload = {
    x402Version: 2,
    error: reason,
    resource: {
      url: resourceUrl,
      description: price?.description || "",
      mimeType: "application/json",
    },
    accepts,
    alternatives: {
      api_key_header: "X-API-Key",
      gumroad_kits: "https://nutty230.gumroad.com/",
      apify_actors: "https://apify.com/0xnut6",
      free_preview_hint: "Append ?preview=true for a free redacted schema preview.",
    },
  };
  const encoded = toBase64(JSON.stringify(payload));
  return new Response(JSON.stringify(payload, null, 2), {
    status: 402,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "PAYMENT-REQUIRED": encoded,
      "X-PAYMENT-REQUIRED": encoded,
      "Access-Control-Expose-Headers": "PAYMENT-REQUIRED, X-PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-Request-Id",
    },
  });
}

async function verifyGumroadLicense(licenseKey, env, fetchImpl) {
  const ids = (env.GUMROAD_PRODUCT_IDS || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (ids.length === 0) return false;
  for (const productId of ids) {
    try {
      const res = await fetchImpl("https://api.gumroad.com/v2/licenses/verify", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          product_id: productId,
          license_key: licenseKey,
          increment_uses_count: "false",
        }).toString(),
      });
      if (res.ok) {
        const data = await res.json();
        if (data?.success && !data?.purchase?.refunded && !data?.purchase?.chargebacked) {
          return true;
        }
      }
    } catch {
      // try next product ID
    }
  }
  return false;
}

export async function authorizeRequest(request, routePath, env = {}, fetchImpl = fetch) {
  const url = new URL(request.url);
  if (url.searchParams.get("preview") === "true") {
    return { authorized: true, mode: "preview", payer: null };
  }

  // 1. Prepaid API Key or Gumroad License Key
  const apiKey = request.headers.get("X-API-Key")?.trim();
  if (apiKey) {
    const allowedKeys = new Set(
      (env.API_KEYS_CSV || "").split(",").map((s) => s.trim()).filter(Boolean)
    );
    if (allowedKeys.has(apiKey)) {
      return { authorized: true, mode: "api_key", payer: "prepaid_key" };
    }
    if (await verifyGumroadLicense(apiKey, env, fetchImpl)) {
      return { authorized: true, mode: "gumroad_license", payer: "gumroad_holder" };
    }
    return {
      authorized: false,
      response: build402Response(routePath, request.url, env, "Invalid X-API-Key or Gumroad license key."),
    };
  }

  // 2. x402 v2 (PAYMENT-SIGNATURE) or v1 (X-PAYMENT) header
  const sigHeader = request.headers.get("PAYMENT-SIGNATURE") || request.headers.get("X-PAYMENT");
  if (!sigHeader) {
    return {
      authorized: false,
      response: build402Response(routePath, request.url, env),
    };
  }

  let paymentPayload;
  try {
    paymentPayload = JSON.parse(fromBase64(sigHeader.trim()));
  } catch {
    return {
      authorized: false,
      response: build402Response(routePath, request.url, env, "Malformed Base64 JSON in PAYMENT-SIGNATURE header."),
    };
  }

  const accepts = buildAccepts(routePath, request.url, env);
  const paymentRequirements = accepts.find((a) => a.network === paymentPayload?.network) || accepts[0];
  const facilitator = (env.X402_FACILITATOR_URL || "https://x402.org/facilitator").replace(/\/$/, "");

  try {
    const verifyRes = await fetchImpl(`${facilitator}/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        x402Version: paymentPayload.x402Version || 2,
        paymentPayload,
        paymentRequirements,
      }),
    });
    if (!verifyRes.ok) {
      return {
        authorized: false,
        response: build402Response(routePath, request.url, env, `x402 facilitator /verify returned HTTP ${verifyRes.status}.`),
      };
    }
    const verifyJson = await verifyRes.json();
    if (!verifyJson?.isValid) {
      return {
        authorized: false,
        response: build402Response(routePath, request.url, env, verifyJson?.invalidReason || "x402 payment signature failed verification."),
      };
    }

    // Settle on-chain via facilitator (non-blocking error fallback surfaces 402 if settlement fails)
    const settleRes = await fetchImpl(`${facilitator}/settle`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        x402Version: paymentPayload.x402Version || 2,
        paymentPayload,
        paymentRequirements,
      }),
    });
    if (!settleRes.ok) {
      return {
        authorized: false,
        response: build402Response(routePath, request.url, env, `x402 facilitator /settle returned HTTP ${settleRes.status}.`),
      };
    }
    const settleJson = await settleRes.json();
    if (settleJson?.success === false) {
      return {
        authorized: false,
        response: build402Response(routePath, request.url, env, settleJson?.errorReason || "x402 settlement rejected."),
      };
    }

    return {
      authorized: true,
      mode: "x402",
      payer: verifyJson.payer || settleJson.payer || "x402_wallet",
      settlementHeader: toBase64(JSON.stringify(settleJson)),
    };
  } catch (err) {
    return {
      authorized: false,
      response: build402Response(routePath, request.url, env, `x402 facilitator unreachable: ${err?.message || String(err)}`),
    };
  }
}

export function buildX402DiscoveryManifest(env = {}) {
  const origin = "https://marginlumen.com";
  return {
    x402Version: 2,
    provider: {
      name: "MarginLumen",
      url: origin,
      openapi: `${origin}/openapi.json`,
      llms_txt: `${origin}/llms.txt`,
      agent_json: `${origin}/.well-known/agent.json`,
    },
    facilitator: env.X402_FACILITATOR_URL || "https://x402.org/facilitator",
    endpoints: Object.entries(ROUTE_PRICING).map(([path, info]) => ({
      method: "POST",
      url: `${origin}${path}`,
      price_usd: info.amountUsd,
      description: info.description,
      preview_url: `${origin}${path}?preview=true`,
      accepts: buildAccepts(path, `${origin}${path}`, env),
    })),
  };
}
