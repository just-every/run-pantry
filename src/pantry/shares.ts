/** Each value's share when `settled` of `total` counts, by largest remainder. The values add up to `total`
 *  and may be negative. The shares are whole cents, add up to exactly `settled`, and equal the values at the end. */
export function shares(values: number[], total: number, settled: number): number[] {
  const t = BigInt(total), exact = values.map(v => BigInt(v) * BigInt(settled))
  const floor = (x: bigint) => x >= 0n || x % t === 0n ? x / t : x / t - 1n
  const base = exact.map(floor)
  let left = settled - base.reduce((a, b) => a + Number(b), 0)
  const order = exact.map((x, i) => ({ i, rem: x - base[i] * t })).sort((a, b) => (a.rem === b.rem ? a.i - b.i : a.rem > b.rem ? -1 : 1))
  const out = base.map(Number)
  for (const { i } of order) { if (left <= 0) break; out[i] += 1; left -= 1 }
  return out
}
