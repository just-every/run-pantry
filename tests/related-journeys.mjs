// Run related scenarios under one Verify registration. Dispose of each
// scenario's worker and browser before starting the next one.
export async function runJourneys(t, steps) {
  const failures = []
  for (const [name, scenario] of steps) {
    const cleanups = []
    try {
      await scenario({ after: cleanup => cleanups.push(cleanup) })
    } catch (error) {
      failures.push(error)
      t.diagnostic(`${name}\n${error.stack ?? error}`)
    } finally {
      for (const cleanup of cleanups) {
        try {
          await cleanup()
        } catch (error) {
          failures.push(error)
          t.diagnostic(`${name} cleanup\n${error.stack ?? error}`)
        }
      }
    }
  }
  if (failures.length) throw new AggregateError(failures, 'Verify journey failed')
}
