import { Agent } from "undici"
import { randomUUID } from "node:crypto"
import type { Response as ImpersResponse } from "impers"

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

// Akamai fingerprints the TLS/HTTP2 client and the request header set. As of
// 02.12.2026 a plain Node/undici handshake and non-browser headers are answered
// with 403 OPS_BLOCKED on every Bahn endpoint, while Safari 18+ impersonation
// with the headers the booking SPA sends gets through. Chrome/Firefox
// fingerprints are currently blocked, so only Safari profiles are used.
// Repro and history: docs/bahn-api-transport.md.
const bahnImpersonationProfile = process.env.BAHN_IMPERSONATE_PROFILE?.trim() || "safari260"

const bahnSafariUserAgent =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15"

function bahnBrowserHeaders(method: string): Record<string, string> {
  return {
    "User-Agent": bahnSafariUserAgent,
    Accept: "application/json",
    "Accept-Language": "de",
    Referer: "https://www.bahn.de/buchung/fahrplan/suche",
    "sec-fetch-dest": "empty",
    "sec-fetch-mode": "cors",
    "sec-fetch-site": "same-origin",
    Priority: "u=1, i",
    "x-correlation-id": `${randomUUID()}_${randomUUID()}`,
    ...(method === "POST" ? { "Content-Type": "application/json; charset=UTF-8" } : {}),
  }
}

// Akamai currently rejects the hybrid X25519MLKEM768 group with OPS_BLOCKED,
// even though Node 24/OpenSSL 3.5 support it. Use the explicit classical
// groups instead; they work across older and newer OpenSSL versions.
const bahnKeyExchangeGroups = "X25519:P-256:P-384"

// Keep the undici major aligned with the one bundled by the Node runtime
// (Node 24 ships undici 7). An Agent from undici 8 passed to the global
// fetch() throws UND_ERR_INVALID_ARG ("invalid onRequestStart method").
const bahnAgent = new Agent({
  // Undici 8 enables HTTP/2 by default. Preserve the previous HTTP/1.1-only
  // behavior used by the scoped bahn.de TLS workaround.
  allowH2: false,
  connect: {
    // Some local Windows/Node setups select an unreachable Akamai IPv6 route
    // for bahn.de and never fall back to the working IPv4 addresses.
    family: 4,
    // Akamai rejects the default Node supported_groups list, the former
    // TLS 1.2 workaround and the hybrid X25519MLKEM768 group with
    // OPS_BLOCKED. Use explicit classical groups while allowing TLS 1.3.
    // Reproduction and limitations: docs/bahn-api-transport.md.
    ecdhCurve: bahnKeyExchangeGroups,
  },
  keepAliveTimeout: 10_000,
  keepAliveMaxTimeout: 60_000,
})

type ImpersModule = typeof import("impers")

let impersModulePromise: Promise<ImpersModule | null> | undefined

// impers is an FFI binding to libcurl-impersonate. Loading it must not break
// the app when the native library is unavailable (for example on a platform
// without a compatible build), so failures fall back to the undici client.
function loadImpers(): Promise<ImpersModule | null> {
  impersModulePromise ??= import("impers").catch((error: unknown) => {
    console.warn(
      "[bahn-http] Safari impersonation unavailable, falling back to undici:",
      error instanceof Error ? error.message : error,
    )
    return null
  })
  return impersModulePromise
}

function wrapImpersResponse(response: ImpersResponse): BahnHttpResponse {
  return {
    status: response.status,
    ok: response.ok,
    text: async () => response.text,
    json: async <T = unknown>() => response.json<T>(),
  }
}

async function fetchWithImpers(
  impers: ImpersModule,
  url: URL,
  options: BahnHttpOptions,
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<BahnHttpResponse> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)

  try {
    const response = await impers.request(options.method || "GET", url.toString(), {
      headers,
      content: options.body,
      impersonate: bahnImpersonationProfile,
      // impers expects seconds, the shared client is configured in ms.
      timeout: Math.max(1, Math.ceil(timeoutMs / 1000)),
      signal: controller.signal,
    })
    return wrapImpersResponse(response)
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error(`Bahn request timed out after ${timeoutMs}ms`)
    }
    throw error
  } finally {
    clearTimeout(timeout)
  }
}

export async function fetchBahn(url: string, options: BahnHttpOptions = {}): Promise<BahnHttpResponse> {
  const parsedUrl = new URL(url)
  if (parsedUrl.protocol !== "https:" || parsedUrl.hostname !== "www.bahn.de") {
    throw new Error("fetchBahn only supports https://www.bahn.de URLs")
  }

  const method = options.method || "GET"
  const timeoutMs = options.timeoutMs || 45_000
  const headers = { ...bahnBrowserHeaders(method), ...options.headers }

  // Prefer the browser-impersonating transport. Native Node TLS is rejected by
  // Akamai regardless of the header set, so undici is only a compatibility
  // fallback for environments where the native library cannot be loaded.
  const impers = await loadImpers()
  if (impers) {
    return fetchWithImpers(impers, parsedUrl, options, headers, timeoutMs)
  }

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)

  try {
    const response = await fetch(parsedUrl, {
      method,
      headers,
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
