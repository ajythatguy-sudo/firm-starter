import { describe, it, expect } from 'vitest'
import { makeBatchFilename } from '../../src/lib/rithmic/sftp'

const FIXED = new Date(Date.UTC(2026, 4, 27, 18, 30, 5))

describe('makeBatchFilename', () => {
  it('formats numeric seq as 4-digit zero-padded (legacy callers)', () => {
    expect(makeBatchFilename(1, FIXED)).toBe('PFM.20260527T183005.0001.csv')
    expect(makeBatchFilename(42, FIXED)).toBe('PFM.20260527T183005.0042.csv')
  })

  it('emits same filename for same numeric seq + same second (collision proof)', () => {
    expect(makeBatchFilename(1, FIXED)).toBe(makeBatchFilename(1, FIXED))
  })

  it('uses string tag verbatim (after sanitization)', () => {
    expect(makeBatchFilename('a1b2c3d4', FIXED)).toBe('PFM.20260527T183005.a1b2c3d4.csv')
  })

  it('sanitizes spec-forbidden chars out of the string tag', () => {

    expect(makeBatchFilename('a b c.d_e', FIXED)).toBe('PFM.20260527T183005.abcde.csv')
    expect(makeBatchFilename('rab_12345_abc', FIXED)).toBe('PFM.20260527T183005.rab12345abc.csv')
  })

  it('distinct batchIds at the same second produce distinct filenames', () => {

    const a = makeBatchFilename('abc12345', FIXED)
    const b = makeBatchFilename('def67890', FIXED)
    expect(a).not.toBe(b)
  })

  it('UTC seconds bump on timestamp change', () => {
    const a = makeBatchFilename('tag', FIXED)
    const b = makeBatchFilename('tag', new Date(FIXED.getTime() + 1_000))
    expect(a).not.toBe(b)
    expect(b).toBe('PFM.20260527T183006.tag.csv')
  })

  it('zero-pads months / days / hours / minutes / seconds', () => {

    const d = new Date(Date.UTC(2026, 0, 5, 2, 3, 4))
    expect(makeBatchFilename(1, d)).toBe('PFM.20260105T020304.0001.csv')
  })

  it('always carries the PFM prefix and .csv suffix', () => {
    const name = makeBatchFilename('xyz', FIXED)
    expect(name.startsWith('PFM.')).toBe(true)
    expect(name.endsWith('.csv')).toBe(true)
  })
})
