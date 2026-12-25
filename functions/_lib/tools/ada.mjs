// Shopify WCAG 2.1 AA Accessibility & Overlay Audit
// Matches marginlumen.com/openapi.json ShopifyAdaAuditRequest -> ShopifyAdaAuditReport
import { validatePublicHttpsUrl } from "../ssrf.mjs";

const OVERLAY_SIGNATURES = [
  { name: "accessiBe", re: /acsbapp\.com|accessibe/i },
  { name: "UserWay", re: /cdn\.userway\.org|userway/i },
  { name: "AudioEye", re: /ws\.audioeye\.com|audioeye/i },
  { name: "EqualWeb", re: /cdn\.equalweb\.com|equalweb/i },
];

export async function runShopifyAdaAudit(body, { fetchImpl = fetch, preview = false } = {}) {
  if (!body || typeof body !== "object") {
    return { error: { status: 400, code: "INVALID_JSON", message: "Request body must be a JSON object." } };
  }
  const { url, include_fix_snippets = true, max_examples_per_rule = 5 } = body;
  const check = validatePublicHttpsUrl(url);
  if (!check.ok) {
    return { error: { status: 400, code: "INVALID_URL", message: check.error } };
  }

  let html = "";
  let statusCode = 0;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const res = await fetchImpl(check.url, {
      method: "GET",
      redirect: "follow",
      headers: { "User-Agent": "MarginLumen-ADA-Auditor/1.0 (+https://marginlumen.com)" },
      signal: controller.signal,
    });
    clearTimeout(timer);
    statusCode = res.status;
    html = (await res.text()).slice(0, 450_000);
  } catch (err) {
    return { error: { status: 502, code: "FETCH_FAILED", message: `Could not fetch storefront HTML: ${err?.message || String(err)}` } };
  }

  const isShopify = /cdn\.shopify\.com|Shopify\.theme|shopify-section/i.test(html);
  const overlays = OVERLAY_SIGNATURES.filter((o) => o.re.test(html)).map((o) => o.name);
  const cap = Math.max(1, Math.min(20, Number(max_examples_per_rule) || 5));

  const findings = [];
  const passed = [];

  // Rule 1: <html lang="...">
  if (!/<html[^>]*\blang\s*=\s*["'][a-zA-Z-]+["']/i.test(html)) {
    findings.push({
      rule_id: "html-has-lang",
      wcag: "3.1.1",
      level: "A",
      title: "Missing lang attribute on <html> element",
      severity: "SERIOUS",
      impact: "Screen readers cannot determine the primary page language.",
      count: 1,
      examples: ["<html>"],
      fix: include_fix_snippets ? { liquid: '<html lang="{{ request.locale.iso_code }}">' } : {},
    });
  } else {
    passed.push("html-has-lang");
  }

  // Rule 2: <title>
  if (!/<title>[^<]+<\/title>/i.test(html)) {
    findings.push({
      rule_id: "document-title",
      wcag: "2.4.2",
      level: "A",
      title: "Missing or empty <title> element",
      severity: "SERIOUS",
      impact: "Assistive technologies rely on page titles to announce navigation context.",
      count: 1,
      examples: ["<head>...</head>"],
      fix: include_fix_snippets ? { liquid: "<title>{{ page_title }} – {{ shop.name }}</title>" } : {},
    });
  } else {
    passed.push("document-title");
  }

  // Rule 3: <img> without alt
  const imgMatches = [...html.matchAll(/<img\b[^>]*>/gi)].map((m) => m[0]);
  const missingAlt = imgMatches.filter((tag) => !/\balt\s*=/i.test(tag));
  if (missingAlt.length > 0) {
    findings.push({
      rule_id: "image-alt",
      wcag: "1.1.1",
      level: "A",
      title: "Images missing alt attribute",
      severity: "CRITICAL",
      impact: "Blind and low-vision shoppers hear raw filenames or nothing for product images.",
      count: missingAlt.length,
      examples: missingAlt.slice(0, cap).map((s) => s.slice(0, 120)),
      fix: include_fix_snippets ? { liquid: '{{ image | image_url: width: 800 | image_tag: alt: image.alt | default: product.title }}' } : {},
    });
  } else {
    passed.push("image-alt");
  }

  // Rule 4: Viewport zoom disabled
  if (/<meta[^>]*name\s*=\s*["']viewport["'][^>]*user-scalable\s*=\s*no/i.test(html)) {
    findings.push({
      rule_id: "meta-viewport",
      wcag: "1.4.4",
      level: "AA",
      title: "Viewport meta tag disables pinch-to-zoom",
      severity: "CRITICAL",
      impact: "Low-vision mobile users cannot zoom to 200%.",
      count: 1,
      examples: ["user-scalable=no"],
      fix: include_fix_snippets ? { html: '<meta name="viewport" content="width=device-width, initial-scale=1">' } : {},
    });
  } else {
    passed.push("meta-viewport");
  }

  // Rule 5: <main> landmark
  if (!/<main\b|role\s*=\s*["']main["']/i.test(html)) {
    findings.push({
      rule_id: "landmark-one-main",
      wcag: "1.3.1",
      level: "A",
      title: "Missing <main> landmark",
      severity: "MODERATE",
      impact: "Keyboard and screen-reader users cannot jump directly to primary storefront content.",
      count: 1,
      examples: ["<body>...</body>"],
      fix: include_fix_snippets ? { liquid: '<main id="MainContent" role="main">{{ content_for_layout }}</main>' } : {},
    });
  } else {
    passed.push("landmark-one-main");
  }

  const penalty = findings.reduce((acc, f) => acc + (f.severity === "CRITICAL" ? 25 : f.severity === "SERIOUS" ? 15 : 8), 0);
  const score = Math.max(0, 100 - penalty);

  const report = {
    meta: {
      schema_version: "1.0.0",
      audited_url: check.url,
      http_status: statusCode,
      audited_at_utc: new Date().toISOString(),
    },
    shopify: {
      detected: isShopify,
      hostname: check.hostname,
    },
    overlays_detected: overlays,
    summary: {
      score,
      total_issues: findings.reduce((acc, f) => acc + f.count, 0),
      rules_failed: findings.length,
      rules_passed: passed.length,
      overlay_warning: overlays.length > 0 ? "Accessibility overlay detected; overlays do not guarantee WCAG 2.1 AA compliance or ADA lawsuit immunity." : null,
    },
    findings: preview ? findings.slice(0, 1) : findings,
    passed_checks: passed,
  };
  if (preview) {
    report.preview_notice = `Preview mode (?preview=true): showing ${report.findings.length} of ${findings.length} failed rules. Pay via x402 ($0.01 USDC) or X-API-Key for full audit.`;
  }
  return { data: report };
}
