import { NextResponse } from "next/server"
import { isPriceSearchDisabled } from "@/lib/shared/feature-flags"

export function getPriceSearchUnavailableResponse() {
  if (!isPriceSearchDisabled()) return null

  return NextResponse.json(
    {
      error:
        "Bestpreissuche und Urlaubsfinder sind vorübergehend deaktiviert. Der Bahn-Server blockiert die Preisabfragen dieser Installation. Du kannst trainscanner.guru selbst hosten; die Anleitung findest du im Repository.",
      code: "PRICE_SEARCH_DISABLED",
      repositoryUrl: "https://github.com/jschae23/trainscanner.guru",
    },
    { status: 503, headers: { "Cache-Control": "no-store" } },
  )
}
