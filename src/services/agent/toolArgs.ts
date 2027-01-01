/** Tool inputs and receipts have one top-level JSON object. Never promote
 * nested fields or turn an error message or a truncated stream into an action. */
export function parseToolObject(raw?: string): Record<string, unknown> | undefined {
  if (!raw) return
  try {
    const value: unknown = JSON.parse(raw)
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
  } catch { /* No structured data. */ }
}

// Reading a historical step can safely yield no fields. Dispatch must
// distinguish unreadable parameters from a legitimate empty object.
export const parseToolArgs = (raw?: string) => parseToolObject(raw) ?? {}
