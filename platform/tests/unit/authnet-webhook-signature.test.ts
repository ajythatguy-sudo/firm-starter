import crypto from 'node:crypto'

import { NextRequest } from 'next/server'
import { afterEach, describe, expect, it } from 'vitest'

import { POST } from '@/app/api/webhooks/authnet/route'
import { verifyWebhookSignature } from '@/lib/authnet'
import {
  isValidAuthnetSignatureKey,
  verifyAuthnetWebhookSignature,
} from '@/lib/authnet-webhook-signature'

const FIXTURE_KEY =
  '000102030405060708090a0b0c0d0e0f' +
  '101112131415161718191a1b1c1d1e1f' +
  '202122232425262728292a2b2c2d2e2f' +
  '303132333435363738393a3b3c3d3e3f'
const FIXTURE_BODY =
  '{"notificationId":"e5afba4c-a3c8-4085-afdf-99596cdacf90",' +
  '"eventType":"net.authorize.payment.refund.created",' +
  '"eventDate":"2026-07-30T12:34:56.789Z",' +
  '"webhookId":"56872c2d-c0fb-4d5d-81fb-f34ac45547a3",' +
  '"payload":{"responseCode":1,"authCode":"90LEGH",' +
  '"avsResponse":"Y","authAmount":12.34,' +
  '"entityName":"transaction","id":"60027744829"}}'
const FIXTURE_DIGEST =
  '68008043167e20741d2d1561c7158172' +
  '484ce05d9196fba86ef56b24a74cbeb3' +
  'cc0e1738c2a4db7ea391304b20d68b12' +
  '6e4f9753e6b59d2efdd7a22a45dd1ed9'

const FIXTURE_TEXT_KEY_DIGEST =
  'e374c7e206b294746140f30f931946b6' +
  'aac79678ee2bf18d2d0c95221e7b7192' +
  'c827c52d48e7dcc9ea0fbcd01ea62357' +
  '73986e2dd2c585d27979bcb85d111f26'

const originalSignatureKey = process.env.AUTHNET_SIGNATURE_KEY

afterEach(() => {
  if (originalSignatureKey === undefined) {
    delete process.env.AUTHNET_SIGNATURE_KEY
  } else {
    process.env.AUTHNET_SIGNATURE_KEY = originalSignatureKey
  }
})

describe('Authorize.net webhook signature verification', () => {
  it('matches a fixed raw-body HMAC vector using the binary hex key', () => {
    expect(verifyAuthnetWebhookSignature({
      rawBody: Buffer.from(FIXTURE_BODY, 'utf8'),
      signatureHeader: `sha512=${FIXTURE_DIGEST}`,
      signatureKey: FIXTURE_KEY,
    })).toBe(true)
    expect(verifyAuthnetWebhookSignature({
      rawBody: FIXTURE_BODY,
      signatureHeader: `SHA512=${FIXTURE_DIGEST.toUpperCase()}`,
      signatureKey: FIXTURE_KEY.toUpperCase(),
    })).toBe(true)
  })

  it('accepts the displayed-key vector Authorize.net actually sends', () => {
    expect(FIXTURE_TEXT_KEY_DIGEST).not.toBe(FIXTURE_DIGEST)
    expect(verifyAuthnetWebhookSignature({
      rawBody: Buffer.from(FIXTURE_BODY, 'utf8'),
      signatureHeader: `sha512=${FIXTURE_TEXT_KEY_DIGEST}`,
      signatureKey: FIXTURE_KEY,
    })).toBe(true)
    expect(verifyAuthnetWebhookSignature({
      rawBody: FIXTURE_BODY,
      signatureHeader: `SHA512=${FIXTURE_TEXT_KEY_DIGEST.toUpperCase()}`,
      signatureKey: FIXTURE_KEY,
    })).toBe(true)
  })

  it('still rejects a MAC keyed on anything but the Signature Key', () => {
    for (const wrongKey of [
      FIXTURE_KEY.replace('3f', '3e'),
      Buffer.from(FIXTURE_KEY, 'hex').toString('base64'),
      FIXTURE_KEY.toUpperCase().split('').reverse().join(''),
    ]) {
      const forged = crypto
        .createHmac('sha512', wrongKey)
        .update(FIXTURE_BODY, 'utf8')
        .digest('hex')
      expect(verifyAuthnetWebhookSignature({
        rawBody: FIXTURE_BODY,
        signatureHeader: `sha512=${forged}`,
        signatureKey: FIXTURE_KEY,
      })).toBe(false)
    }
  })

  it('binds the exact raw bytes including whitespace and Unicode', () => {
    const unicodeBody = `${FIXTURE_BODY}\n{"note":"café ☕"}`
    const unicodeDigest = crypto
      .createHmac('sha512', Buffer.from(FIXTURE_KEY, 'hex'))
      .update(Buffer.from(unicodeBody, 'utf8'))
      .digest('hex')
    expect(verifyAuthnetWebhookSignature({
      rawBody: unicodeBody,
      signatureHeader: `sha512=${unicodeDigest}`,
      signatureKey: FIXTURE_KEY,
    })).toBe(true)
    expect(verifyAuthnetWebhookSignature({
      rawBody: `${unicodeBody} `,
      signatureHeader: `sha512=${unicodeDigest}`,
      signatureKey: FIXTURE_KEY,
    })).toBe(false)
  })

  it('rejects malformed keys and headers without normalizing them', () => {
    for (const signatureKey of [
      '',
      FIXTURE_KEY.slice(2),
      `${FIXTURE_KEY}00`,
      ` ${FIXTURE_KEY}`,
      FIXTURE_KEY.replace('00', 'zz'),
    ]) {
      expect(isValidAuthnetSignatureKey(signatureKey)).toBe(false)
      expect(verifyAuthnetWebhookSignature({
        rawBody: FIXTURE_BODY,
        signatureHeader: `sha512=${FIXTURE_DIGEST}`,
        signatureKey,
      })).toBe(false)
    }
    for (const signatureHeader of [
      '',
      FIXTURE_DIGEST,
      `sha256=${FIXTURE_DIGEST}`,
      `sha512=${FIXTURE_DIGEST.slice(2)}`,
      ` sha512=${FIXTURE_DIGEST}`,
      `sha512=${FIXTURE_DIGEST} `,
      `sha512=${FIXTURE_DIGEST.replace('68', 'zz')}`,
    ]) {
      expect(verifyAuthnetWebhookSignature({
        rawBody: FIXTURE_BODY,
        signatureHeader,
        signatureKey: FIXTURE_KEY,
      })).toBe(false)
    }
  })

  it('fails closed through the environment-backed route helper', () => {
    delete process.env.AUTHNET_SIGNATURE_KEY
    expect(verifyWebhookSignature(
      FIXTURE_BODY,
      `sha512=${FIXTURE_DIGEST}`,
    )).toBe(false)

    process.env.AUTHNET_SIGNATURE_KEY = 'not-a-hex-key'
    expect(verifyWebhookSignature(
      FIXTURE_BODY,
      `sha512=${FIXTURE_DIGEST}`,
    )).toBe(false)

    process.env.AUTHNET_SIGNATURE_KEY = FIXTURE_KEY
    expect(verifyWebhookSignature(
      FIXTURE_BODY,
      `sha512=${FIXTURE_DIGEST}`,
    )).toBe(true)
    expect(verifyWebhookSignature(
      `${FIXTURE_BODY}\n`,
      `sha512=${FIXTURE_DIGEST}`,
    )).toBe(false)
  })

  it('verifies request bytes before strictly decoding webhook JSON', async () => {
    process.env.AUTHNET_SIGNATURE_KEY = FIXTURE_KEY
    const rawBytes = Buffer.from(
      '{"notificationId":"fixture-byte-route","eventType":'
      + '"net.authorize.customer.created","payload":{"note":"café ☕"}}',
      'utf8',
    )
    const digest = crypto
      .createHmac('sha512', Buffer.from(FIXTURE_KEY, 'hex'))
      .update(rawBytes)
      .digest('hex')
    const validResponse = await POST(new NextRequest(
      'https://pilot.test/api/webhooks/authnet',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-ANET-Signature': `sha512=${digest}`,
        },
        body: rawBytes,
      },
    ))
    expect(validResponse.status).toBe(200)
    await expect(validResponse.json()).resolves.toEqual({
      received: true,
    })

    const invalidUtf8 = Uint8Array.from([
      0x7b,
      0x22,
      0x78,
      0x22,
      0x3a,
      0x22,
      0xc3,
      0x28,
      0x22,
      0x7d,
    ])
    const invalidResponse = await POST(new NextRequest(
      'https://pilot.test/api/webhooks/authnet',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-ANET-Signature': `sha512=${digest}`,
        },
        body: invalidUtf8,
      },
    ))
    expect(invalidResponse.status).toBe(400)
    await expect(invalidResponse.json()).resolves.toEqual({
      error: 'Invalid body',
    })
  })

  it('does not classify a signed fraud hold as a refund or void', async () => {
    process.env.AUTHNET_SIGNATURE_KEY = FIXTURE_KEY
    const rawBytes = Buffer.from(JSON.stringify({
      notificationId: 'a13b978b-d6f3-48cd-9c0f-e2c9d8ab6356',
      eventType: 'net.authorize.payment.fraud.held',
      eventDate: '2026-07-30T13:00:00Z',
      payload: {
        responseCode: 4,
        entityName: 'transaction',
        id: '60027744000',
        merchantReferenceId: 'rl0123456789abcdef12',
      },
    }))
    const digest = crypto
      .createHmac('sha512', Buffer.from(FIXTURE_KEY, 'hex'))
      .update(rawBytes)
      .digest('hex')

    const result = await POST(new NextRequest(
      'https://pilot.test/api/webhooks/authnet',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-ANET-Signature': `sha512=${digest}`,
        },
        body: rawBytes,
      },
    ))

    expect(result.status).toBe(200)
    await expect(result.json()).resolves.toEqual({
      received: true,
      fraud: 'held_pending_review',
    })
  })

  it('rejects a non-string reversal transaction ID before reporting I/O', async () => {
    process.env.AUTHNET_SIGNATURE_KEY = FIXTURE_KEY
    const rawBytes = Buffer.from(JSON.stringify({
      notificationId: 'a13b978b-d6f3-48cd-9c0f-e2c9d8ab6356',
      eventType: 'net.authorize.payment.refund.created',
      eventDate: '2026-07-30T13:00:00Z',
      payload: {
        responseCode: 1,
        authAmount: 12.34,
        entityName: 'transaction',
        id: 60027744829,
        merchantReferenceId: 'Rrefundrequest12345',
      },
    }))
    const digest = crypto
      .createHmac('sha512', Buffer.from(FIXTURE_KEY, 'hex'))
      .update(rawBytes)
      .digest('hex')

    const result = await POST(new NextRequest(
      'https://pilot.test/api/webhooks/authnet',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-ANET-Signature': `sha512=${digest}`,
        },
        body: rawBytes,
      },
    ))

    expect(result.status).toBe(200)
    await expect(result.json()).resolves.toEqual({
      received: true,
      warning: 'invalid_transaction_id',
    })
  })
})
