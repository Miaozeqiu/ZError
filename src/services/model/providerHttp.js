export default async function ensureOk(response) {
  // This function is also embedded in the standalone preset. Keep it self-contained.
  if (response.ok) return
  let body = ''
  try { body = (await response.text()).trim() } catch {}
  let payload
  try { payload = JSON.parse(body) } catch {}
  const status = response.status || 0
  const fields = typeof payload?.error === 'object' && payload.error ? payload.error : payload
  const code = typeof fields?.code === 'string' ? fields.code : undefined
  const param = typeof fields?.param === 'string' ? fields.param : undefined
  const detail = fields?.message || payload?.message || payload?.error || body
  const text = typeof detail === 'string' ? detail : JSON.stringify(detail)
  const prefix = 'HTTP ' + status + (response.statusText ? ' ' + response.statusText : '')
  // Only an explicit rejection of this optional field permits a second request.
  // Some compatible servers return a single plain diagnostic instead of a code.
  const usageFields = ['stream_options', 'stream_options.include_usage', 'include_usage']
  const unsupportedUsage = param !== undefined
    ? usageFields.includes(param) && (!code || ['unsupported_parameter', 'unsupported_field', 'unknown_parameter',
        'unrecognized_parameter', 'invalid_parameter', 'invalid_request_error', 'extra_forbidden'].includes(code))
    : /^(?:unsupported|unrecognized|unexpected|unknown) (?:request )?(?:field|parameter|argument)[: ]+['"]?(?:stream_options(?:\.include_usage)?|include_usage)['"]?(?:[ .,:]|$)/i.test(text)
  throw Object.assign(new Error(prefix + (text ? ': ' + text : '')), { status, code, param, unsupportedUsage })
}
