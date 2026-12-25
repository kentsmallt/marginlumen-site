// Passive Security Posture Pre-Check (deterministic JSON Schema v1.0.0)
// Matches marginlumen.com/openapi.json SecurityPostureAuditRequest -> SecurityPostureAuditReport
import { validatePublicHttpsUrl } from "../ssrf.mjs";

const SECRET_PATTERNS = [
  { name: "AWS Access Key", re: /AKIA[0-9A-Z]{16}/ },
  { name: "OpenAI / Stripe / API Secret", re: /\b(sk-[a-zA-Z0-9_-]{20,}|sk_live_[a-zA-Z0-9]{16,})\b/ },
  { name: "GitHub Token", re: /\b(ghp_[a-zA-Z0-9]{30,}|github_pat_[a-zA-Z0-9_]{30,})\b/ },
  { name: "Private Key Block", re: /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
];

const SEVERITY_WEIGHT = { CRITICAL: 25, HIGH: 15, MEDIUM: 8, LOW: 3, INFO: 0, PASS: 0 };

function computeGrade(riskScore) {
  if (riskScore <= 10) return { grade: "A", pass_fail: "PASS", action: "PROCEED" };
  if (riskScore <= 25) return { grade: "B", pass_fail: "PASS", action: "PROCEED" };
  if (riskScore <= 45) return { grade: "C", pass_fail: "WARN", action: "PROCEED_WITH_CAUTION" };
  if (riskScore <= 70) return { grade: "D", pass_fail: "FAIL", action: "BLOCK_AND_REMEDIATE" };
  return { grade: "F", pass_fail: "FAIL", action: "BLOCK_AND_REMEDIATE" };
}

export async function runSecurityPostureAudit(body, { fetchImpl = fetch, preview = false } = {}) {
  if (!body || typeof body !== "object") {
    return { error: { status: 400, code: "INVALID_JSON", message: "Request body must be a JSON object." } };
  }
  const { target_name, url, domain, mcp_config, repo_snapshot, authorization_confirmed } = body;
  if (typeof target_name !== "string" || !target_name.trim()) {
    return { error: { status: 400, code: "MISSING_TARGET_NAME", message: "target_name is required." } };
  }
  if (authorization_confirmed !== true) {
    return {
      error: {
        status: 400,
        code: "AUTHORIZATION_REQUIRED",
        message: "authorization_confirmed must be true. Passive checks may only be run on targets you own or are authorized to assess.",
      },
    };
  }

  let targetUrl = null;
  if (url) {
    const check = validatePublicHttpsUrl(url);
    if (!check.ok) return { error: { status: 400, code: "SSRF_BLOCKED", message: check.error } };
    targetUrl = check.url;
  } else if (domain) {
    const check = validatePublicHttpsUrl(`https://${String(domain).replace(/^https?:\/\//i, "")}`);
    if (!check.ok) return { error: { status: 400, code: "SSRF_BLOCKED", message: check.error } };
    targetUrl = check.url;
  }

  const findings = [];

  // 1. Passive HTTP header inspection
  if (targetUrl) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 7000);
      const res = await fetchImpl(targetUrl, { method: "GET", redirect: "follow", signal: controller.signal });
      clearTimeout(timer);
      const h = res.headers;

      const hsts = h.get("strict-transport-security");
      findings.push(
        hsts
          ? { id: "HDR-HSTS", domain: "transport", severity: "PASS", title: "HSTS header present", evidence: hsts, remediation: "Maintain max-age >= 31536000.", location: targetUrl }
          : { id: "HDR-HSTS", domain: "transport", severity: "HIGH", title: "Missing Strict-Transport-Security (HSTS)", evidence: "Header absent on HTTPS response", remediation: "Add Strict-Transport-Security: max-age=31536000; includeSubDomains", location: targetUrl }
      );

      const csp = h.get("content-security-policy");
      findings.push(
        csp
          ? { id: "HDR-CSP", domain: "headers", severity: "PASS", title: "Content-Security-Policy present", evidence: csp.slice(0, 140), remediation: "Periodically audit unsafe-inline / unsafe-eval.", location: targetUrl }
          : { id: "HDR-CSP", domain: "headers", severity: "MEDIUM", title: "Missing Content-Security-Policy (CSP)", evidence: "Header absent", remediation: "Define a strict default-src 'self' CSP header.", location: targetUrl }
      );

      const xcto = h.get("x-content-type-options");
      if (!xcto || xcto.toLowerCase() !== "nosniff") {
        findings.push({ id: "HDR-XCTO", domain: "headers", severity: "LOW", title: "Missing X-Content-Type-Options: nosniff", evidence: xcto || "absent", remediation: "Set X-Content-Type-Options: nosniff.", location: targetUrl });
      } else {
        findings.push({ id: "HDR-XCTO", domain: "headers", severity: "PASS", title: "X-Content-Type-Options nosniff enforced", evidence: xcto, remediation: "None", location: targetUrl });
      }

      const xfo = h.get("x-frame-options");
      if (!xfo && !(csp && csp.includes("frame-ancestors"))) {
        findings.push({ id: "HDR-CLICKJACK", domain: "headers", severity: "MEDIUM", title: "No clickjacking protection (X-Frame-Options / frame-ancestors)", evidence: "Both X-Frame-Options and CSP frame-ancestors absent", remediation: "Add X-Frame-Options: DENY or CSP frame-ancestors 'none'.", location: targetUrl });
      }

      const acao = h.get("access-control-allow-origin");
      const acac = h.get("access-control-allow-credentials");
      if (acao === "*" && acac?.toLowerCase() === "true") {
        findings.push({ id: "HDR-CORS", domain: "cors", severity: "CRITICAL", title: "Wildcard CORS with credentials enabled", evidence: "Access-Control-Allow-Origin: * + Allow-Credentials: true", remediation: "Restrict Access-Control-Allow-Origin to explicit trusted origins.", location: targetUrl });
      }

      const server = h.get("server");
      if (server && /\d+\.\d+/.test(server)) {
        findings.push({ id: "HDR-BANNER", domain: "disclosure", severity: "LOW", title: "Server version banner disclosed", evidence: server, remediation: "Strip version numbers from Server header.", location: targetUrl });
      }
    } catch (err) {
      findings.push({
        id: "NET-UNREACHABLE",
        domain: "transport",
        severity: "INFO",
        title: "Remote target fetch failed during passive check",
        evidence: err?.message || String(err),
        remediation: "Verify target is publicly reachable over HTTPS.",
        location: targetUrl,
      });
    }
  }

  // 2. Static MCP config & repo snapshot inspection
  const staticBlob = JSON.stringify({ mcp_config: mcp_config || null, repo_snapshot: repo_snapshot || null });
  for (const pat of SECRET_PATTERNS) {
    if (pat.re.test(staticBlob)) {
      findings.push({
        id: `SEC-SECRET-${pat.name.replace(/\W+/g, "_").toUpperCase()}`,
        domain: "secrets",
        severity: "CRITICAL",
        title: `Potential hardcoded secret detected (${pat.name})`,
        evidence: "Pattern matched inside submitted mcp_config / repo_snapshot (value redacted).",
        remediation: "Rotate the credential immediately and load secrets from an encrypted vault or env vars.",
        location: "mcp_config/repo_snapshot",
      });
    }
  }
  if (mcp_config && /"http:\/\/(?!localhost|127\.0\.0\.1)/i.test(JSON.stringify(mcp_config))) {
    findings.push({
      id: "MCP-PLAINTEXT-HTTP",
      domain: "mcp",
      severity: "HIGH",
      title: "Plaintext HTTP endpoint in MCP server configuration",
      evidence: "Non-localhost http:// URL found in mcp_config",
      remediation: "Use https:// with TLS for all remote MCP endpoints.",
      location: "mcp_config",
    });
  }

  const summaryCounts = { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0, INFO: 0, PASS: 0 };
  let rawScore = 0;
  for (const f of findings) {
    summaryCounts[f.severity] = (summaryCounts[f.severity] || 0) + 1;
    rawScore += SEVERITY_WEIGHT[f.severity] || 0;
  }
  const riskScore = Math.min(100, rawScore);
  const { grade, pass_fail, action } = computeGrade(riskScore);

  const report = {
    schema_version: "1.0.0",
    target_name: target_name.trim(),
    audited_at_utc: new Date().toISOString(),
    target_url: targetUrl,
    target_repo: repo_snapshot?.repo || null,
    risk_score: riskScore,
    grade,
    pass_fail,
    recommended_action: action,
    summary_counts: summaryCounts,
    scorecard: {
      transport_ok: !findings.some((f) => f.domain === "transport" && (f.severity === "CRITICAL" || f.severity === "HIGH")),
      headers_ok: !findings.some((f) => f.domain === "headers" && (f.severity === "CRITICAL" || f.severity === "HIGH" || f.severity === "MEDIUM")),
      secrets_clean: !findings.some((f) => f.domain === "secrets" && f.severity === "CRITICAL"),
      mcp_safe: !findings.some((f) => f.domain === "mcp" && (f.severity === "CRITICAL" || f.severity === "HIGH")),
    },
    findings: preview ? findings.slice(0, 2) : findings,
  };
  if (preview) {
    report.preview_notice = `Preview mode (?preview=true): showing ${report.findings.length} of ${findings.length} findings. Pay via x402 ($0.01 USDC) or X-API-Key for full report.`;
  }
  return { data: report };
}
