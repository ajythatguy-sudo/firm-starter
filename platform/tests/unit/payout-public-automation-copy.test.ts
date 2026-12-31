import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const source = (path: string) =>
  readFileSync(resolve(process.cwd(), path), 'utf8')

describe('public payout automation copy', () => {
  it('describes evidence gaps as automatic pending recovery, not manual review', () => {
    const rules = source('src/app/rules/page.tsx')

    expect(rules).toContain(
      'Compliance approval and payment execution are separate stages',
    )
    expect(rules).toContain('the system retries automatically')
    expect(rules).toContain(
      'This is not an approval, denial, rule-violation finding, or manual-review queue.',
    )
    expect(rules).toContain('Missing evidence cannot by itself deny you')
    expect(rules).not.toContain('approves and pays your payout')
    expect(rules).not.toContain('Payout auto-fires')
    expect(rules).not.toContain('held for a manual look')
    expect(rules).not.toContain('manual look before a decision')
  })

  it('separates deterministic compliance decisions from payment-rail execution', () => {
    const privacy = source('src/app/legal/privacy/page.tsx')

    expect(privacy).toContain('a server-side evaluator applies')
    expect(privacy).toContain(
      'deterministic checks own the compliance decision',
    )
    expect(privacy).toContain('automated recovery retries it')
    expect(privacy).toContain(
      'Compliance approval is separate from payment execution.',
    )
    expect(privacy).toContain(
      'Depending on the selected method and current payment-rail configuration',
    )
    expect(privacy).toContain('the evaluator itself does not move money')
    expect(privacy).not.toContain(
      'approved requests trigger an automatic Mercury payment proposal',
    )
    expect(privacy).not.toContain(
      'The only human gate is the second-signer 2FA approval Mercury requires',
    )
  })
})
