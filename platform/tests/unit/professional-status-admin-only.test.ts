import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(__dirname, '..', '..')
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8')
const stripComments = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

describe('reactivateUserSubscription refuses a professional hold', () => {
  const src = stripComments(read('src/lib/volumetrica.ts'))
  const fnStart = src.indexOf('export async function reactivateUserSubscription')
  const fnBody = src.slice(fnStart, src.indexOf('\nexport ', fnStart + 10))

  it('is found (the anchor has not drifted)', () => {
    expect(fnStart).toBeGreaterThan(-1)
    expect(fnBody.length).toBeGreaterThan(200)
  })

  it('never calls confirmSubscription', () => {

    expect(fnBody).not.toMatch(/confirmSubscription\s*\(/)
  })

  it('still handles status 4 explicitly rather than silently falling through', () => {

    expect(fnBody).toMatch(/status === 4/)
  })

  it('resets the trader to NON-professional instead of holding them', () => {

    expect(fnBody).toMatch(/resetUserToNonProfessional\s*\(/)
  })

  it('checks the vendor result rather than assuming it worked', () => {

    expect(fnBody).toMatch(/reset\.success/)
    expect(fnBody).toMatch(/\[ALERT\]/)
  })
})

describe('the reset is locked to NoPRO so it cannot be re-picked', () => {
  it('resetUserToNonProfessional pins allowedSelfCertification to 1', () => {
    const src = stripComments(read('src/lib/volumetrica.ts'))
    const at = src.indexOf('export async function resetUserToNonProfessional')
    expect(at).toBeGreaterThan(-1)
    const body = src.slice(at, src.indexOf('\n}', at))

    expect(body).toMatch(/allowedSelfCertification:\s*1\b/)
  })
})

describe('the Volumetrica webhook pushes a declared PRO off, and tells them', () => {
  const src = stripComments(read('src/app/api/webhooks/volumetrica/route.ts'))

  it('resets them and mirrors the flag locally', () => {
    expect(src).toMatch(/volumetricaResetToNonProfessional\s*\(/)
    expect(src).toMatch(/isProfessional:\s*false/)
  })

  it('clears the pending review — there is nothing left to adjudicate', () => {
    expect(src).toMatch(/clearProfessionalReview\s*\(/)
  })

  it('emails the trader, because Volumetrica sends nothing for this reset', () => {

    expect(src).toMatch(/sendProfessionalResetToNonProfessionalEmail\s*\(/)
  })

  it('no longer asks the trader to prove professional status', () => {

    expect(src).not.toMatch(/sendProfessionalDeclarationEmails\s*\(/)
  })
})

describe('the admin adjudication path is the only confirmer', () => {
  it('the admin subscriptions route confirms AND records AND clears the review', () => {
    const src = read('src/app/api/admin/subscriptions/route.ts')
    expect(src).toMatch(/confirmSubscription\s*\(/)

    expect(src).toMatch(/isProfessional:\s*true/)
    expect(src).toMatch(/clearProfessionalReview\s*\(/)
  })

  it('no PRODUCTION code other than the admin route calls confirmSubscription', () => {
    const { execSync } = require('node:child_process') as typeof import('node:child_process')
    const hits = execSync(
      `grep -rln "confirmSubscription" ${JSON.stringify(join(ROOT, 'src'))} || true`,
      { encoding: 'utf8' },
    )
      .split('\n')
      .map(l => l.trim())
      .filter(Boolean)
      .map(l => l.replace(ROOT + '/', ''))

      .filter(l => !/(^|\/)__tests__\//.test(l) && !/\.test\.tsx?$/.test(l))
      .sort()

    expect(hits).toEqual([

      'src/lib/volumetrica.ts',

      'src/app/api/admin/subscriptions/route.ts',
    ].sort())
  })
})

describe('requestProfessionalReview never grants the flag itself', () => {
  it('does not touch is_professional', () => {
    const db = read('src/lib/db.ts')
    const start = db.indexOf('export async function requestProfessionalReview')
    expect(start).toBeGreaterThan(-1)
    const body = db.slice(start, db.indexOf('\nexport ', start + 10))
    expect(body).not.toMatch(/is_professional/)
    expect(body).not.toMatch(/isProfessional/)
  })
})
