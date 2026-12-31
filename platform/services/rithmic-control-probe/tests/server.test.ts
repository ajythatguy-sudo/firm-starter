import { strict as assert } from 'node:assert'
import { request as httpRequest } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, it } from 'node:test'
import type { Server } from 'node:http'
import {
  createControlProbeServer,
  MAX_PROBE_REQUEST_BYTES,
  VENDOR_CONTROL_SOURCE_UNCONFIRMED,
} from '../src/server'

let server: Server
let origin: string

beforeEach(async () => {
  server = createControlProbeServer()
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  const address = server.address() as AddressInfo
  origin = `http://127.0.0.1:${address.port}`
})

afterEach(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve())
  })
})

async function expectJson(
  response: Response,
  status: number,
  body: Record<string, unknown>,
): Promise<void> {
  assert.equal(response.status, status)
  assert.equal(
    response.headers.get('content-type'),
    'application/json; charset=utf-8',
  )
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await response.json(), body)
}

describe('inert Rithmic control-probe scaffold', () => {
  it('reports process liveness without claiming vendor readiness', async () => {
    await expectJson(
      await fetch(`${origin}/health/live`),
      200,
      { ok: true, status: 'live' },
    )
  })

  it('fails readiness closed with the stable unconfirmed-source code', async () => {
    await expectJson(
      await fetch(`${origin}/health/ready`),
      503,
      { ok: false, code: VENDOR_CONTROL_SOURCE_UNCONFIRMED },
    )
  })

  it('accepts no probe and emits no evidence while the source is unconfirmed', async () => {
    await expectJson(
      await fetch(`${origin}/v1/control-probes`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          deliberately: 'not interpreted as a vendor probe contract',
        }),
      }),
      503,
      { ok: false, code: VENDOR_CONTROL_SOURCE_UNCONFIRMED },
    )
  })

  it('allows an exactly-at-limit body but still fails the probe closed', async () => {
    await expectJson(
      await fetch(`${origin}/v1/control-probes`, {
        method: 'POST',
        body: Buffer.alloc(MAX_PROBE_REQUEST_BYTES, 0x61),
      }),
      503,
      { ok: false, code: VENDOR_CONTROL_SOURCE_UNCONFIRMED },
    )
  })

  it('rejects an oversized declared body before interpreting it', async () => {
    await expectJson(
      await fetch(`${origin}/v1/control-probes`, {
        method: 'POST',
        body: Buffer.alloc(MAX_PROBE_REQUEST_BYTES + 1, 0x61),
      }),
      413,
      {
        ok: false,
        code: 'request_too_large',
        maxBytes: MAX_PROBE_REQUEST_BYTES,
      },
    )
  })

  it('bounds chunked requests that have no Content-Length header', async () => {
    const result = await new Promise<{ status: number; body: string }>(
      (resolve, reject) => {
        const url = new URL('/v1/control-probes', origin)
        const request = httpRequest({
          hostname: url.hostname,
          port: url.port,
          path: url.pathname,
          method: 'POST',
          headers: {
            'transfer-encoding': 'chunked',
          },
        }, (response) => {
          const chunks: Buffer[] = []
          response.on('data', (chunk: Buffer) => chunks.push(chunk))
          response.on('end', () => {
            resolve({
              status: response.statusCode ?? 0,
              body: Buffer.concat(chunks).toString('utf8'),
            })
          })
        })
        request.on('error', reject)
        request.write(Buffer.alloc(MAX_PROBE_REQUEST_BYTES, 0x61))
        request.end(Buffer.from('b'))
      },
    )

    assert.equal(result.status, 413)
    assert.deepEqual(JSON.parse(result.body), {
      ok: false,
      code: 'request_too_large',
      maxBytes: MAX_PROBE_REQUEST_BYTES,
    })
  })

  it('returns 404 for unknown paths and unsupported methods', async () => {
    for (const [path, method] of [
      ['/health', 'GET'],
      ['/health/live', 'POST'],
      ['/health/ready', 'POST'],
      ['/v1/control-probes', 'GET'],
      ['/v1/anything-else', 'POST'],
    ]) {
      await expectJson(
        await fetch(`${origin}${path}`, { method }),
        404,
        { ok: false, code: 'not_found' },
      )
    }
  })
})
