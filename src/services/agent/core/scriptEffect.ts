import { parseBrowserSource } from '../../browser/scriptSyntax'

// Only syntax can tell a comment or a string from an access or a write.
// This is a conservative effect classifier, not a sandbox for arbitrary JS.
type Syntax = { type: string; [key: string]: any }
type ScriptIssue = 'syntax' | 'frame' | 'navigation' | 'activation'
type Analysis = { readOnly: boolean; issue?: ScriptIssue }
const domReads = new Set(['querySelector', 'querySelectorAll', 'getElementById', 'getElementsByClassName', 'getElementsByTagName', 'getAttribute', 'hasAttribute', 'getBoundingClientRect'])
const forbiddenProperties = new Set(['constructor', '__proto__', 'prototype'])
const globals = new Set(['document', 'location', 'window', 'undefined', 'NaN', 'Infinity'])
const frameProperties = new Set(['contentWindow', 'contentDocument'])
const activationMethods = new Set(['click', 'dispatchevent', 'submit', 'requestsubmit'])
const textProperties = new Set(['textContent', 'innerText', 'title', 'href'])
const textReads = new Set(['includes', 'startsWith', 'endsWith', 'indexOf', 'trim', 'toLowerCase', 'toUpperCase'])

function constantKey(key?: Syntax): string | undefined {
  if (!key) return
  if (key.type === 'Literal' && (typeof key.value === 'string' || Number.isSafeInteger(key.value))) return String(key.value)
  if (key.type === 'TemplateLiteral' && !key.expressions.length) return key.quasis[0].value.cooked
  if (key.type === 'BinaryExpression' && key.operator === '+') {
    const left = constantKey(key.left)
    const right = constantKey(key.right)
    if (left !== undefined && right !== undefined) return left + right
  }
}

const property = (node: Syntax): string => node.computed ? constantKey(node.property) ?? '' : node.property.name
const locationTarget = (node: Syntax) => node.type === 'Identifier' ? node.name === 'location'
  : node.type === 'MemberExpression' && property(node) === 'location'

function activationCall(callee: Syntax): boolean {
  if (callee.type === 'ChainExpression') return activationCall(callee.expression)
  if (callee.type === 'Identifier') return activationMethods.has(callee.name.toLowerCase())
  if (callee.type !== 'MemberExpression') return false
  const method = property(callee)
  if (['call', 'apply', 'bind'].includes(method)) return activationCall(callee.object)
  return activationMethods.has(method.toLowerCase())
}

function restrictedAccess(root: Syntax): ScriptIssue | undefined {
  const pending = [root]
  let activation = false
  while (pending.length) {
    const node = pending.pop()!
    if (node.type === 'MemberExpression' && frameProperties.has(property(node))) return 'frame'
    if (node.type === 'ObjectPattern' && node.properties.some((item: Syntax) => item.type === 'Property'
      && frameProperties.has(item.computed ? constantKey(item.key) ?? '' : item.key.name ?? item.key.value))) return 'frame'
    const write = node.type === 'AssignmentExpression' ? node.left
      : node.type === 'UpdateExpression' || (node.type === 'UnaryExpression' && node.operator === 'delete') ? node.argument : null
    if (write && (locationTarget(write) || (write.type === 'MemberExpression'
      && (property(write) === 'src' || locationTarget(write.object))))) return 'navigation'
    if (node.type === 'CallExpression' && activationCall(node.callee)) activation = true
    if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression') {
      const method = property(node.callee)
      if (locationTarget(node.callee.object) && ['assign', 'replace', 'reload'].includes(method)) return 'navigation'
      if (method === 'setAttribute' && constantKey(node.arguments[0])?.toLowerCase() === 'src') return 'navigation'
    }
    for (const child of Object.values(node)) {
      if (Array.isArray(child)) {
        for (const item of child) if (item?.type) pending.push(item)
      } else if (child?.type) pending.push(child)
    }
  }
  if (activation) return 'activation'
}

/** Shared by eval policy, wait predicates, the operation journal and completion. */
export function analyzeBrowserScript(script: string): Analysis {
  if (typeof script !== 'string' || !script.trim() || script.length > 20_000) return { readOnly: false, issue: 'syntax' }
  try {
    const { tree: root } = parseBrowserSource(script)
    const issue = restrictedAccess(root)
    if (issue) return { readOnly: false, issue }
    const dom = (node: Syntax): boolean => {
      if (node.type === 'ChainExpression') return dom(node.expression)
      if (node.type === 'Identifier') return node.name === 'document'
      if (node.type === 'MemberExpression') return dom(node.object) && ['body', 'head', 'documentElement', 'parentElement', 'firstElementChild', 'nextElementSibling', 'ownerDocument'].includes(property(node))
      return node.type === 'CallExpression' && node.callee.type === 'MemberExpression'
        && dom(node.callee.object) && domReads.has(property(node.callee))
    }
    const safe = (node: Syntax, locals: Set<string>, inFunction = false): boolean => {
      if (!node) return true
      const child = (value: Syntax) => safe(value, locals, inFunction)
      switch (node.type) {
        case 'Program': case 'BlockStatement': {
          const scope = new Set(locals)
          return node.body.every((item: Syntax) => safe(item, scope, inFunction))
        }
        case 'ExpressionStatement': return child(node.expression)
        case 'ReturnStatement': return child(node.argument)
        case 'Literal': return true
        case 'Identifier': return locals.has(node.name) || globals.has(node.name)
        case 'VariableDeclaration': return inFunction && node.declarations.every((item: Syntax) => {
          if (item.id.type !== 'Identifier' || globals.has(item.id.name) || !child(item.init)) return false
          locals.add(item.id.name); return true
        })
        case 'ChainExpression': return child(node.expression)
        case 'MemberExpression': return child(node.object) && Boolean(property(node)) && !forbiddenProperties.has(property(node))
        case 'UnaryExpression': return node.operator !== 'delete' && child(node.argument)
        case 'BinaryExpression': case 'LogicalExpression': return child(node.left) && child(node.right)
        case 'ConditionalExpression': return child(node.test) && child(node.consequent) && child(node.alternate)
        case 'ArrayExpression': return node.elements.every(child)
        case 'ObjectExpression': return node.properties.every((item: Syntax) => item.type === 'Property' && item.kind === 'init' && !item.computed && !item.method && child(item.value))
        case 'TemplateLiteral': return node.expressions.every(child)
        case 'CallExpression': {
          if (!node.arguments.every(child)) return false
          const callee = node.callee
          if (callee.type === 'ArrowFunctionExpression' || callee.type === 'FunctionExpression') {
            return !callee.async && !callee.generator && !callee.id && callee.params.length === 0 && safe(callee.body, new Set(locals), true)
          }
          // Common wait predicates on text read directly from the DOM.
          // A similarly named method on a page-defined object stays unknown.
          if (callee.type === 'MemberExpression' && textReads.has(property(callee))) {
            const text = callee.object
            return text.type === 'MemberExpression' && textProperties.has(property(text)) && dom(text.object) && child(text)
          }
          // Only actual document-rooted DOM reads. Arbitrary objects with the
          // same method names, aliases, computed calls and callbacks are unknown.
          return callee.type === 'MemberExpression' && dom(callee.object)
            && domReads.has(property(callee)) && child(callee.object)
        }
        default: return false
      }
    }
    return { readOnly: safe(root, new Set()) }
  } catch { return { readOnly: false, issue: 'syntax' } }
}

export const isReadOnlyBrowserScript = (script: string) => analyzeBrowserScript(script).readOnly
