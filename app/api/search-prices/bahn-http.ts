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
