import { parse } from 'acorn'

const options = { ecmaVersion: 'latest', allowReturnOutsideFunction: true } as const

/** Browser tools accept an expression or a function body. Keep the syntax
 * inspected by the host and the value returned by the wrapper in sync. */
export function parseBrowserSource(source: string) {
  if (source.trimStart().startsWith('{')) {
    // In this position a standalone object represents data, not a block
    // with labelled statements. An actual block still parses below.
    const value = source.trimEnd()
    const expression = value.endsWith(';') ? value.slice(0, -1) : value
    try { return { tree: parse('(' + expression + '\n)', options), expression } }
    catch { /* Fall back to a statement list. */ }
  }
  const tree = parse(source, options)
  const first = tree.body[0]
  if (tree.body.length !== 1 || first.type !== 'ExpressionStatement') return { tree }
  // Acorn excludes trailing comments and includes a terminating semicolon
  // in the statement range. Use the expression's own span to omit both.
  return { tree, expression: source.slice(first.expression.start, first.expression.end) }
}
