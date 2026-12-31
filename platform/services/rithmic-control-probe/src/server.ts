import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http'

export const VENDOR_CONTROL_SOURCE_UNCONFIRMED =
  'vendor_control_source_unconfirmed' as const

export const MAX_PROBE_REQUEST_BYTES = 16 * 1024

type BodyReadResult =
  | 'ok'
  | 'invalid_content_length'
  | 'request_aborted'
  | 'request_too_large'

function writeJson(
  response: ServerResponse,
  statusCode: number,
  body: Readonly<Record<string, unknown>>,
): void {
  const encoded = JSON.stringify(body)
  response.writeHead(statusCode, {
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(encoded, 'utf8'),
    'content-type': 'application/json; charset=utf-8',
    'x-content-type-options': 'nosniff',
  })
  response.end(encoded)
}

function pathnameOf(request: IncomingMessage): string {
  return (request.url ?? '').split('?', 1)[0]
}

function consumeBoundedBody(
  request: IncomingMessage,
): Promise<BodyReadResult> {
  const contentLength = request.headers['content-length']
  if (contentLength !== undefined) {
    const normalized = contentLength.trim()
    if (!/^\d+$/.test(normalized)) {
      request.resume()
      return Promise.resolve('invalid_content_length')
    }
    const declaredBytes = Number(normalized)
    if (!Number.isSafeInteger(declaredBytes)) {
      request.resume()
      return Promise.resolve('invalid_content_length')
    }
    if (declaredBytes > MAX_PROBE_REQUEST_BYTES) {
      request.resume()
      return Promise.resolve('request_too_large')
    }
  }

  return new Promise((resolve) => {
    let receivedBytes = 0
    let settled = false

    const settle = (result: BodyReadResult): void => {
      if (settled) return
      settled = true
      resolve(result)
    }

    request.on('data', (chunk: Buffer | string) => {
      if (settled) return
      receivedBytes += Buffer.isBuffer(chunk)
        ? chunk.byteLength
        : Buffer.byteLength(chunk, 'utf8')
      if (receivedBytes > MAX_PROBE_REQUEST_BYTES) {

        request.resume()
        settle('request_too_large')
      }
    })
    request.on('end', () => settle('ok'))
    request.on('aborted', () => settle('request_aborted'))
    request.on('error', () => settle('request_aborted'))
  })
}

async function route(
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  const method = request.method ?? ''
  const pathname = pathnameOf(request)

  if (method === 'GET' && pathname === '/health/live') {
    writeJson(response, 200, {
      ok: true,
      status: 'live',
    })
    return
  }

  if (method === 'GET' && pathname === '/health/ready') {
    writeJson(response, 503, {
      ok: false,
      code: VENDOR_CONTROL_SOURCE_UNCONFIRMED,
    })
    return
  }

  if (method === 'POST' && pathname === '/v1/control-probes') {
    const bodyResult = await consumeBoundedBody(request)
    if (bodyResult === 'request_too_large') {
      writeJson(response, 413, {
        ok: false,
        code: 'request_too_large',
        maxBytes: MAX_PROBE_REQUEST_BYTES,
      })
      return
    }
    if (
      bodyResult === 'invalid_content_length'
      || bodyResult === 'request_aborted'
    ) {
      writeJson(response, 400, {
        ok: false,
        code: 'invalid_request',
      })
      return
    }
    writeJson(response, 503, {
      ok: false,
      code: VENDOR_CONTROL_SOURCE_UNCONFIRMED,
    })
    return
  }

  request.resume()
  writeJson(response, 404, {
    ok: false,
    code: 'not_found',
  })
}

export function createControlProbeServer(): Server {
  const server = createServer((request, response) => {
    void route(request, response).catch(() => {
      if (response.headersSent) {
        response.destroy()
        return
      }
      writeJson(response, 500, {
        ok: false,
        code: 'internal_error',
      })
    })
  })

  server.maxHeadersCount = 64
  server.headersTimeout = 5_000
  server.requestTimeout = 10_000
  server.keepAliveTimeout = 5_000
  return server
}
