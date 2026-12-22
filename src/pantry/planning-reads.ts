// Planning many records in one call asks the same questions of the books for
// each: the chart, the tax codes, the customer. Within one plan the answer is
// read once. Nothing is written through it: the batch that follows goes to the
// real database, where its guards test the books again.
export function planningReads(db: D1Database): D1Database {
  const seen = new Map<string, Promise<D1Result<Record<string, unknown>>>>()
  const statement = (sql: string, params: unknown[] = []) => {
    const read = async () => {
      const key = JSON.stringify([sql, params])
      if (!seen.has(key)) seen.set(key, db.prepare(sql).bind(...params).all())
      return structuredClone(await seen.get(key)!)
    }
    return {
      bind: (...next: unknown[]) => statement(sql, next), all: read,
      async first(column?: string) {
        const row = (await read()).results[0] ?? null
        return row && column ? row[column] ?? null : row
      },
    }
  }
  return { prepare: (sql: string) => statement(sql) } as unknown as D1Database
}
