export type PublicJsonRequestRejection =
  | { status: 403; reason: 'cross_origin' }
  | { status: 415; reason: 'json_required' }

export type BoundedRequestBody =
  | { ok: true; text: string }
  | { ok: false; status: 400 | 413; reason: 'invalid_utf8' | 'too_large' }

export function rejectUnsafePublicJsonRequest(
  request: Request,
): PublicJsonRequestRejection | null {
  const mediaType = (request.headers.get('content-type') || '')
    .split(';', 1)[0]
    .trim()
    .toLowerCase()
  if (mediaType !== 'application/json') {
    return { status: 415, reason: 'json_required' }
  }

  const fetchSite = (request.headers.get('sec-fetch-site') || '')
    .trim()
    .toLowerCase()
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
    return { status: 403, reason: 'cross_origin' }
  }

  const origin = request.headers.get('origin')
  if (origin) {
    try {
      if (new URL(origin).origin !== new URL(request.url).origin) {
        return { status: 403, reason: 'cross_origin' }
      }
    } catch {
      return { status: 403, reason: 'cross_origin' }
    }
  }

  return null
}

export async function readBoundedUtf8RequestBody(
  request: Request,
  maxBytes: number,
): Promise<BoundedRequestBody> {
  const declaredLength = request.headers.get('content-length')
  if (declaredLength !== null) {
    const parsedLength = Number(declaredLength)
    if (
      !Number.isSafeInteger(parsedLength)
      || parsedLength < 0
      || parsedLength > maxBytes
    ) {
      return { ok: false, status: 413, reason: 'too_large' }
    }
  }

  if (!request.body) return { ok: true, text: '' }

  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let totalBytes = 0

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      totalBytes += value.byteLength
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined)
        return { ok: false, status: 413, reason: 'too_large' }
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }

  const bytes = new Uint8Array(totalBytes)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }

  try {
    return {
      ok: true,
      text: new TextDecoder('utf-8', { fatal: true }).decode(bytes),
    }
  } catch {
    return { ok: false, status: 400, reason: 'invalid_utf8' }
  }
}
