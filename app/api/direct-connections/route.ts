import { NextRequest, NextResponse } from "next/server"
import { logError } from "@/lib/shared/logger"
import { getDirectConnectionsDb, readOverviewCompressed, readOverviewJson } from "./direct-connections-db"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const LOG_SCOPE = "direktverbindungen.data"

const CACHE_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "public, max-age=3600, stale-while-revalidate=86400",
  "Vary": "Accept-Encoding",
}

export async function GET(request: NextRequest) {
  try {
    const database = await getDirectConnectionsDb()

    // Der Overview-JSON ist ~41 MB unkomprimiert. Wir liefern die in der DB
    // bereits gzip-komprimierten Bytes direkt aus und sparen so sowohl den
    // 41-MB-String im RAM als auch die Kompression pro Request.
    const acceptsGzip = /\bgzip\b/i.test(request.headers.get("accept-encoding") ?? "")
    if (acceptsGzip) {
      return new NextResponse(readOverviewCompressed(database), {
        headers: { ...CACHE_HEADERS, "Content-Encoding": "gzip" },
      })
    }

    return new NextResponse(readOverviewJson(database), { headers: CACHE_HEADERS })
  } catch (error) {
    logError(LOG_SCOPE, "Direct connections data unavailable", error)
    return NextResponse.json(
      { error: "Direct connections data unavailable" },
      { status: 503 }
    )
  }
}
