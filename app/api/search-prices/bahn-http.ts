import { Agent } from "undici"

interface BahnHttpOptions {
  method?: "GET" | "POST"
  headers?: Record<string, string>
  body?: string
  timeoutMs?: number
}

interface BahnHttpResponse {
  status: number
  ok: boolean
  text: () => Promise<string>
  json: <T = unknown>() => Promise<T>
}

export function isTemporaryBahnNetworkError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false
  const maybeError = error as { code?: unknown; cause?: unknown }
  const code = maybeError.code
  const causeCode = maybeError.cause && typeof maybeError.cause === "object" ? (maybeError.cause as { code?: unknown }).code : undefined
  const TEMPORARY_NETWORK_ERROR_CODES = new Set([
    "ECONNRESET",
    "ECONNREFUSED",
    "ENETUNREACH",
    "EHOSTUNREACH",
    "ETIMEDOUT",
    "UND_ERR_SOCKET",
    "UND_ERR_HEADERS_TIMEOUT",
    "UND_ERR_BODY_TIMEOUT",
    "UND_ERR_CONNECT_TIMEOUT",
  ])
  if (typeof code === "string" && TEMPORARY_NETWORK_ERROR_CODES.has(code)) return true
  if (typeof causeCode === "string" && TEMPORARY_NETWORK_ERROR_CODES.has(causeCode)) return true
  if (error instanceof Error && /timed out|timeout|socket hang up|ECONNRESET/i.test(error.message)) return true
  return false
}

const [opensslMajor, opensslMinor] = process.versions.openssl.split(".").map(Number)
const bahnKeyExchangeGroups = opensslMajor > 3 || (opensslMajor === 3 && opensslMinor >= 5)
  ? "X25519MLKEM768:X25519:P-256:P-384"
  : "X25519:P-256:P-384"

const bahnAgent = new Agent({
  // Undici 8 enables HTTP/2 by default. Preserve the previous HTTP/1.1-only
  // behavior used by the scoped bahn.de TLS workaround.
  allowH2: false,
  connect: {
    // Some local Windows/Node setups select an unreachable Akamai IPv6 route
    // for bahn.de and never fall back to the working IPv4 addresses.
    family: 4,
    // Akamai rejects the default Node supported_groups list and the former
    // TLS 1.2 workaround with OPS_BLOCKED. Use explicit groups while allowing
    // TLS 1.3; keep hybrid key exchange on OpenSSL 3.5+ (Node 24+).
    // Reproduction and limitations: docs/bahn-api-transport.md.
    ecdhCurve: bahnKeyExchangeGroups,
  },
  keepAliveTimeout: 10_000,
  keepAliveMaxTimeout: 60_000,
})

export async function fetchBahn(url: string, options: BahnHttpOptions = {}): Promise<BahnHttpResponse> {
  const parsedUrl = new URL(url)
  if (parsedUrl.protocol !== "https:" || parsedUrl.hostname !== "www.bahn.de") {
    throw new Error("fetchBahn only supports https://www.bahn.de URLs")
  }

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs || 45_000)

  try {
    const response = await fetch(parsedUrl, {
      method: options.method || "GET",
      headers: options.headers,
      body: options.body,
      signal: controller.signal,
      // Keep the TLS compatibility settings scoped to this Bahn client.
      dispatcher: bahnAgent,
    } as RequestInit & { dispatcher: unknown })

    return {
      status: response.status,
      ok: response.ok,
      text: () => response.text(),
      json: <T = unknown>() => response.json() as Promise<T>,
    }
  } finally {
    clearTimeout(timeout)
  }
}
