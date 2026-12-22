// The test Worker, held to D1's 1,000 statements for one shop page or one call of costs. The local
// database has no such limit of its own.
import worker from './worker'

function limited(db: any) {
  let used = 0
  const count = (statements: number) => { if ((used += statements) > 1000) throw new Error('D1 runs at most 1,000 statements for one request') }
  const real = new WeakMap<object, any>()
  const wrap = (statement: any): any => {
    const held: any = { bind: (...values: any[]) => wrap(statement.bind(...values)) }
    for (const method of ['first', 'all', 'run', 'raw']) held[method] = (...args: any[]) => { count(1); return statement[method](...args) }
    real.set(held, statement)
    return held
  }
  return { prepare: (sql: string) => wrap(db.prepare(sql)), batch: (list: any[]) => { count(list.length); return db.batch(list.map(s => real.get(s) ?? s)) } }
}

export default {
  ...worker,
  async fetch(request: Request, env: any, ctx: ExecutionContext) {
    const page = new URL(request.url).pathname === '/mcp' && /pantry\.(sales|costs)\.record/.test(await request.clone().text())
    return worker.fetch(request, page ? { ...env, DB: limited(env.DB) } : env, ctx)
  },
}
