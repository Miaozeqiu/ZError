import { parseToolObject } from '../toolArgs'

export type ToolDefinition = { type: 'function'; function: { name: string; description?: string; parameters?: Record<string, any> } }
/** Registry/schema checking is deterministic and runs before any handler or optional hook. */
export const toolRegistry = (definitions: unknown[]) => {
  const registry = new Map<string, ToolDefinition>()
  for (const value of definitions) {
    const tool = value as ToolDefinition
    if (tool?.type !== 'function' || !tool.function?.name) continue
    if (registry.has(tool.function.name)) throw new Error(`重复工具定义：${tool.function.name}`)
    registry.set(tool.function.name, tool)
  }
  return registry
}
// Website payloads can also be arrays or scalars. Only model function
// arguments have the additional requirement of a top-level object.
export const validateSchemaValue = (value: unknown, schema: Record<string, any>, path = '参数'): string | undefined => {
  if (schema.enum && !schema.enum.some((item: unknown) => JSON.stringify(item) === JSON.stringify(value))) {
    const choices = JSON.stringify(schema.enum)
    return `${path} 不在允许值中` + (choices.length <= 200 ? '，可选 ' + choices : '')
  }
  if (schema.anyOf && !schema.anyOf.some((part: any) => !validateSchemaValue(value, part, path))) {
    const choices = schema.anyOf.map((part: any) => part.required?.join('、') || part.type).filter(Boolean)
    return `${path} 不符合任一允许格式` + (choices.length ? '，请提供 ' + choices.join(' 或 ').slice(0, 240) : '')
  }
  // JSON Schema permits a branch with only "required" on a parent object.
  const kind = schema.type ?? (schema.required && value && typeof value === 'object' && !Array.isArray(value) ? 'object' : undefined)
  if (kind === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return `${path} 必须是对象`
    const row = value as Record<string, unknown>
    for (const key of schema.required || []) if (!Object.hasOwn(row, key) || row[key] === undefined) return `${path}.${key} 缺失`
    for (const [key, item] of Object.entries(row)) {
      if (schema.properties && Object.hasOwn(schema.properties, key)) { const error = validateSchemaValue(item, schema.properties[key], `${path}.${key}`); if (error) return error }
      else if (schema.additionalProperties === false) return `${path}.${key} 未声明`
    }
  } else if (kind === 'array') {
    if (!Array.isArray(value)) return `${path} 必须是数组`
    if (value.length < (schema.minItems ?? 0) || value.length > (schema.maxItems ?? Infinity)) {
      return `${path} 数量超出范围（${schema.minItems ?? 0} 至 ${schema.maxItems ?? '不限'} 项）`
    }
    if (schema.uniqueItems && new Set(value.map(item => JSON.stringify(item))).size < value.length) return `${path} 不允许重复项`
    for (let index = 0; index < value.length; index++) { const error = validateSchemaValue(value[index], schema.items || {}, `${path}[${index}]`); if (error) return error }
  } else if (kind === 'null' && value !== null) return `${path} 必须是 null`
  else if (kind === 'string' && typeof value !== 'string') return `${path} 必须是字符串`
  else if (kind === 'boolean' && typeof value !== 'boolean') return `${path} 必须是布尔值`
  else if ((kind === 'number' || kind === 'integer') && (typeof value !== 'number' || !Number.isFinite(value) || (kind === 'integer' && !Number.isInteger(value)))) return `${path} 必须是有效数字`
  if (typeof value === 'number' && (value < (schema.minimum ?? -Infinity) || value > (schema.maximum ?? Infinity))) {
    return `${path} 数值超出范围（${schema.minimum ?? '不限'} 至 ${schema.maximum ?? '不限'}）`
  }
  if (typeof value === 'string' && (schema.minLength != null || schema.maxLength != null)) {
    const length = Array.from(value).length
    if (length < (schema.minLength ?? 0) || length > (schema.maxLength ?? Infinity)) {
      return `${path} 长度超出范围（${schema.minLength ?? 0} 至 ${schema.maxLength ?? '不限'} 个字符）`
    }
  }
  return undefined
}
const argumentRecoveryHint = (schema: Record<string, any>) => {
  const messages = ['本次工具调用未执行。请按本工具的参数定义修正后再调用。']
  const description = typeof schema.description === 'string' ? schema.description.trim() : ''
  if (schema.type === 'object') {
    messages.push('请直接在 JSON 对象的顶层填写已声明的字段。')
    const fields = Object.keys(schema.properties || {})
    const required = schema.required || []
    if (fields.length) messages.push(`已声明字段为 ${fields.join('、').slice(0, 300)}。`)
    if (required.length) messages.push(`必填字段为 ${required.join('、').slice(0, 300)}。`)
    if (!description && !validateSchemaValue({}, schema)) messages.push('当前操作无需填写可选字段时，可传 {}。')
  }
  if (description) messages.push(description.slice(0, 300))
  return messages.join('')
}

export const validateToolCall = (
  definitions: unknown[],
  call: { name: string; arguments: string },
  options?: { includeArgumentHint?: boolean },
) => {
  const registry = toolRegistry(definitions)
  const tool = registry.get(call.name)
  if (!tool) {
    return '当前页面、会话或权限下无此工具，请使用最新工具列表。'
  }
  const schema = tool.function.parameters || { type: 'object' }
  const args = parseToolObject(call.arguments || '{}')
  if (!args) {
    return options?.includeArgumentHint
      ? `工具参数不是合法 JSON 对象。${argumentRecoveryHint(schema)}`
      : '工具参数不是合法 JSON 对象。请根据工具定义修正，本次调用未执行。'
  }
  const error = validateSchemaValue(args, schema)
  return error && options?.includeArgumentHint ? `${error}。${argumentRecoveryHint(schema)}` : error
}
