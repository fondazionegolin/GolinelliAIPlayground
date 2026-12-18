/** Arithmetic in sketch units. No implicit multiplication or executable expressions. */
export function parseNumber(text: string | undefined, lookup?: (name: string) => number | null): number | null {
  if (!text?.trim() || text.length > 128) return null
  const source = text.trim().replace(/,/g, '.').replace(/−/g, '-').replace(/[×·]/g, '*').replace(/÷/g, '/')
  const tokens = source.match(/(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?|[a-z_]\w*|\S/gi) ?? []
  let i = 0
  const take = (symbol: string) => {
    if (tokens[i] !== symbol) return false
    i++
    return true
  }
  function atom(): number {
    if (take('-')) return -atom()
    if (take('+')) return atom()
    if (take('(')) {
      const value = sum()
      return take(')') ? value : NaN
    }
    const token = tokens[i++]
    if (!token) return NaN
    if (token === 'pi' || token === 'π') return Math.PI
    if (/^[a-z_]/i.test(token)) return lookup?.(token) ?? NaN
    return Number(token)
  }
  function product(): number {
    let v = atom()
    while (tokens[i] === '*' || tokens[i] === '/') {
      const op = tokens[i++], right = atom()
      v = op === '*' ? v * right : right === 0 ? NaN : v / right
    }
    return v
  }
  function sum(): number {
    let v = product()
    while (tokens[i] === '+' || tokens[i] === '-') {
      const op = tokens[i++], right = product()
      v = op === '+' ? v + right : v - right
    }
    return v
  }
  const value = sum()
  return i === tokens.length && Number.isFinite(value) ? value : null
}
