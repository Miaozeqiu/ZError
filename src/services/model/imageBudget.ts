// Unknown formats and remote images keep the conservative fallback. Only inspect a
// bounded header, never fetch a URL or decode the pixels while editing a draft.
export const IMAGE_CONTEXT_TOKENS = 4096

function dimensions(url: string): [number, number] | undefined {
  const header = /^data:image\/(png|jpe?g|gif|webp);base64,/i.exec(url)
  if (!header) return
  const raw = atob(url.slice(header[0].length, header[0].length + (header[1].toLowerCase().startsWith('jp') ? 4096 : 64)))
  const bytes = new DataView(Uint8Array.from(raw, c => c.charCodeAt(0)).buffer)
  if (raw.startsWith('\x89PNG\r\n\x1a\n') && raw.slice(12, 16) === 'IHDR') return [bytes.getUint32(16), bytes.getUint32(20)]
  if (raw.startsWith('GIF8')) return [bytes.getUint16(6, true), bytes.getUint16(8, true)]
  if (raw.startsWith('RIFF') && raw.slice(8, 16) === 'WEBPVP8X') {
    return [1 + (bytes.getUint32(23, true) >>> 8), 1 + (bytes.getUint32(26, true) >>> 8)]
  }
  if (!raw.startsWith('\xff\xd8')) return
  for (let i = 2; i + 8 < raw.length && bytes.getUint8(i) === 255;) {
    const marker = bytes.getUint8(i + 1)
    if (marker >= 0xc0 && marker <= 0xc3) return [bytes.getUint16(i + 7), bytes.getUint16(i + 5)]
    i += 2 + bytes.getUint16(i + 2)
  }
}

/** Local estimate, not a provider-specific billing formula. */
export function estimateImageTokens(image?: string | { url?: string; detail?: string }): number {
  if (typeof image === 'object' && image?.detail === 'low') return 256
  const url = typeof image === 'string' ? image : image?.url
  try {
    const size = url && dimensions(url)
    if (size && size[0] && size[1]) {
      const tiles = Math.ceil(size[0] / 512) * Math.ceil(size[1] / 512)
      return Math.min(IMAGE_CONTEXT_TOKENS, 128 + 256 * tiles)
    }
  } catch { /* incomplete or invalid header */ }
  return IMAGE_CONTEXT_TOKENS
}
