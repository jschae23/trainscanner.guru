// Läuft einmal beim Start des Next.js-Servers (Node-Runtime).
// wärmt die Direct-Connections-Datenbank bzw. den komprimierten Overview-Cache vor,
// damit der erste Seitenaufruf nicht die DB öffnen/mappen und entpacken muss.
export function register(): void {
  if (process.env.NEXT_RUNTIME !== "nodejs") return
  if (process.env.NEXT_PHASE === "phase-production-build") return

  // Nicht awaiten: ein eventuell nötiger 71-MB-Download soll den Serverstart nicht blockieren.
  void (async () => {
    try {
      const { getDirectConnectionsDb, readOverviewCompressed } = await import(
        "./app/api/direct-connections/direct-connections-db"
      )
      const database = await getDirectConnectionsDb()
      readOverviewCompressed(database)
    } catch (error) {
      console.warn(
        "[instrumentation] Direct connections prewarm skipped:",
        error instanceof Error ? error.message : error,
      )
    }
  })()
}
