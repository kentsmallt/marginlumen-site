// Deterministic Taiwan 2026 Cross-Border Tariff, De Minimis & Landed-Cost Engine
// Matches marginlumen.com/openapi.json TwTariffCalcRequest -> TwTariffCalcResponse

const DEFAULT_FX_TO_TWD = {
  TWD: 1,
  USD: 32.5,
  CNY: 4.5,
  JPY: 0.215,
  EUR: 35.0,
};

const VALID_CURRENCIES = new Set(Object.keys(DEFAULT_FX_TO_TWD));
const VALID_CHANNELS = new Set(["express", "postal", "general_import"]);

function round2(n) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function runTwTariffCalc(body, { preview = false } = {}) {
  if (!body || typeof body !== "object") {
    return { error: { status: 400, code: "INVALID_JSON", message: "Request body must be a JSON object." } };
  }
  const {
    hs_code,
    goods_value,
    currency,
    fx_rate_to_twd,
    international_freight = 0,
    insurance = 0,
    duty_rate_pct,
    commodity_tax_rate_pct = 0,
    channel = "express",
    duty_free_releases_this_half_year = 0,
    excluded_goods = false,
    selling_price_twd,
    other_costs_twd = 0,
  } = body;

  if (typeof hs_code !== "string" || !/^[0-9.\-]{4,14}$/.test(hs_code.trim())) {
    return { error: { status: 400, code: "INVALID_HS_CODE", message: "hs_code must be a 4-14 char numeric HS code (e.g. '8517.13')." } };
  }
  if (typeof goods_value !== "number" || !Number.isFinite(goods_value) || goods_value < 0) {
    return { error: { status: 400, code: "INVALID_GOODS_VALUE", message: "goods_value must be a non-negative number." } };
  }
  if (!VALID_CURRENCIES.has(currency)) {
    return { error: { status: 400, code: "INVALID_CURRENCY", message: "currency must be one of TWD, USD, CNY, JPY, EUR." } };
  }
  if (typeof duty_rate_pct !== "number" || !Number.isFinite(duty_rate_pct) || duty_rate_pct < 0 || duty_rate_pct > 200) {
    return { error: { status: 400, code: "INVALID_DUTY_RATE", message: "duty_rate_pct must be between 0 and 200." } };
  }
  if (!VALID_CHANNELS.has(channel)) {
    return { error: { status: 400, code: "INVALID_CHANNEL", message: "channel must be express, postal, or general_import." } };
  }

  const fx = typeof fx_rate_to_twd === "number" && fx_rate_to_twd > 0 ? fx_rate_to_twd : DEFAULT_FX_TO_TWD[currency];
  const freight = Math.max(0, Number(international_freight) || 0);
  const ins = Math.max(0, Number(insurance) || 0);
  const commRate = Math.max(0, Number(commodity_tax_rate_pct) || 0);
  const releases = Math.max(0, Math.floor(Number(duty_free_releases_this_half_year) || 0));

  // CIF Customs Value in TWD (Taiwan Customs Act Art. 29)
  const customsValueTwd = round2((goods_value + freight + ins) * fx);

  // Taiwan Customs Act Art. 49 de minimis rule:
  // <= NT$2,000, not excluded goods (tobacco/alcohol/agricultural), express/postal, <= 6 times per half-year (before this shipment -> releases < 6)
  const eligibleChannel = channel === "express" || channel === "postal";
  const underThreshold = customsValueTwd <= 2000;
  const underQuota = releases < 6;
  const qualifiesDeMinimis = eligibleChannel && underThreshold && underQuota && !excluded_goods;

  let reason = "Qualifies for Taiwan NT$2,000 de minimis exemption (Customs Act Art. 49).";
  if (!eligibleChannel) reason = "general_import channel does not qualify for express/postal de minimis exemption.";
  else if (excluded_goods) reason = "Excluded goods (e.g., tobacco, alcohol, regulated agricultural items) are ineligible for de minimis.";
  else if (!underThreshold) reason = `Customs value NT$${customsValueTwd} exceeds the NT$2,000 de minimis threshold.`;
  else if (!underQuota) reason = `Half-year duty-free quota exhausted (${releases}/6 already used).`;

  const importDutyTwd = qualifiesDeMinimis ? 0 : round2(customsValueTwd * (duty_rate_pct / 100));
  const commodityTaxBase = customsValueTwd + importDutyTwd;
  const commodityTaxTwd = qualifiesDeMinimis ? 0 : round2(commodityTaxBase * (commRate / 100));
  const vatBase = customsValueTwd + importDutyTwd + commodityTaxTwd;
  const vatTwd = qualifiesDeMinimis ? 0 : round2(vatBase * 0.05);
  const totalTaxesTwd = round2(importDutyTwd + commodityTaxTwd + vatTwd);
  const otherTwd = Math.max(0, Number(other_costs_twd) || 0);
  const landedCostTwd = round2(customsValueTwd + totalTaxesTwd + otherTwd);

  let margin = null;
  if (typeof selling_price_twd === "number" && Number.isFinite(selling_price_twd) && selling_price_twd > 0) {
    const grossProfit = round2(selling_price_twd - landedCostTwd);
    const grossMarginPct = round2((grossProfit / selling_price_twd) * 100);
    const roiPct = landedCostTwd > 0 ? round2((grossProfit / landedCostTwd) * 100) : null;
    margin = {
      selling_price_twd: round2(selling_price_twd),
      gross_profit_twd: grossProfit,
      gross_margin_pct: grossMarginPct,
      roi_pct: roiPct,
    };
  }

  const result = {
    schema_version: "1.0.0",
    hs_code: hs_code.trim(),
    customs_value_twd: customsValueTwd,
    de_minimis: {
      threshold_twd: 2000,
      half_year_limit: 6,
      used_before_this_shipment: releases,
      qualifies: qualifiesDeMinimis,
      reason,
    },
    charges_twd: {
      import_duty_twd: importDutyTwd,
      commodity_tax_twd: commodityTaxTwd,
      vat_5pct_twd: vatTwd,
      total_taxes_twd: totalTaxesTwd,
      other_costs_twd: round2(otherTwd),
    },
    landed_cost_twd: landedCostTwd,
    margin,
    rules: [
      "Taiwan Customs Act Art. 29: Customs value is CIF (goods + international freight + insurance).",
      "Taiwan Customs Act Art. 49: Express/postal parcels <= NT$2,000 are exempt up to 6 times per half-year (excluding tobacco/alcohol/restricted agriculture).",
      "Value-Added Business Tax Act Art. 20: Import VAT is 5% on (CIF + Import Duty + Commodity Tax).",
    ],
    disclaimer: "Deterministic estimate for planning only; final assessment is determined by Taiwan Customs Administration (MOF).",
  };

  if (preview) {
    result.preview_notice = "Preview mode (?preview=true). Remove ?preview=true and pay via x402 ($0.005 USDC) or X-API-Key for production SLA.";
  }
  return { data: result };
}
