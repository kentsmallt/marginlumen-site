// Strict SSRF guard for passive outbound HTTP fetches in Cloudflare Workers
const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "metadata.google.internal",
  "metadata",
  "169.254.169.254",
  "0.0.0.0",
  "[::1]",
  "::1",
]);

function isPrivateIpv4(host) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const [a, b, c, d] = m.slice(1).map(Number);
  if ([a, b, c, d].some((n) => n > 255)) return true;
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  return false;
}

export function validatePublicHttpsUrl(rawUrl) {
  if (typeof rawUrl !== "string" || rawUrl.trim().length === 0) {
    return { ok: false, error: "URL must be a non-empty string." };
  }
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, error: "Invalid URL format." };
  }
  if (parsed.protocol !== "https:") {
    return { ok: false, error: "Only https:// URLs are permitted for passive remote inspection." };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: "Credentials in URL are not permitted." };
  }
  const host = parsed.hostname.toLowerCase();
  if (
    BLOCKED_HOSTNAMES.has(host) ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".localhost") ||
    isPrivateIpv4(host) ||
    host.startsWith("[fe80:") ||
    host.startsWith("[fc") ||
    host.startsWith("[fd") ||
    host.startsWith("[::ffff:")
  ) {
    return { ok: false, error: "Target host is blocked by SSRF policy (private/internal address)." };
  }
  return { ok: true, url: parsed.toString(), hostname: host };
}
