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
const validate = (value: unknown, schema: Record<string, any>, path: string): string | undefined => {
  if (schema.enum && !schema.enum.some((item: unknown) => JSON.stringify(item) === JSON.stringify(value))) return `${path} 不在允许值中`
  if (schema.anyOf && !schema.anyOf.some((part: any) => !validate(value, part, path))) return `${path} 不符合任一允许格式`
  const kind = schema.type
  if (kind === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return `${path} 必须是对象`
    const row = value as Record<string, unknown>
    for (const key of schema.required || []) if (!Object.hasOwn(row, key) || row[key] === undefined) return `${path}.${key} 缺失`
    for (const [key, item] of Object.entries(row)) {
      if (schema.properties && Object.hasOwn(schema.properties, key)) { const error = validate(item, schema.properties[key], `${path}.${key}`); if (error) return error }
      else if (schema.additionalProperties === false) return `${path}.${key} 未声明`
    }
  } else if (kind === 'array') {
    if (!Array.isArray(value)) return `${path} 必须是数组`
    if (value.length < (schema.minItems ?? 0) || value.length > (schema.maxItems ?? Infinity)) return `${path} 数量超出范围`
    for (let index = 0; index < value.length; index++) { const error = validate(value[index], schema.items || {}, `${path}[${index}]`); if (error) return error }
  } else if (kind === 'null' && value !== null) return `${path} 必须是 null`
  else if (kind === 'string' && typeof value !== 'string') return `${path} 必须是字符串`
  else if (kind === 'boolean' && typeof value !== 'boolean') return `${path} 必须是布尔值`
  else if ((kind === 'number' || kind === 'integer') && (typeof value !== 'number' || !Number.isFinite(value) || (kind === 'integer' && !Number.isInteger(value)))) return `${path} 必须是有效数字`
  if (typeof value === 'number' && (value < (schema.minimum ?? -Infinity) || value > (schema.maximum ?? Infinity))) return `${path} 数值超出范围`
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
    if (!description && !validate({}, schema, '参数')) messages.push('当前操作无需填写可选字段时，可传 {}。')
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
    const directory = registry.get('load_agent_tools')
    const deferred = directory?.function.parameters?.properties?.names?.items?.enum
    if (Array.isArray(deferred) && deferred.includes(call.name)) {
      return `工具尚未加载。请先调用 load_agent_tools，参数为 ${JSON.stringify({ names: [call.name] })}，收到新参数定义后继续调用，无需用户重新发消息。`
    }
    return '工具未在本轮注册，不能执行；请只使用当前提供的工具。'
  }
  const schema = tool.function.parameters || { type: 'object' }
  let args: unknown
  try { args = JSON.parse(call.arguments || '{}') } catch {
    return options?.includeArgumentHint
      ? `工具参数不是合法 JSON。${argumentRecoveryHint(schema)}`
      : '工具参数不是合法 JSON；请根据工具定义修正，不会尝试执行。'
  }
  const error = validate(args, schema, '参数')
  return error && options?.includeArgumentHint ? `${error}。${argumentRecoveryHint(schema)}` : error
}
