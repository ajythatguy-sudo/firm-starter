import { describe, expect, it } from 'vitest'
import { escapeCsvCell } from '@/lib/csv-safety'

describe('escapeCsvCell', () => {
  it.each([
    ['equals', '=SUM(A1:A2)', "'=SUM(A1:A2)"],
    ['plus', '+SUM(A1:A2)', "'+SUM(A1:A2)"],
    ['minus', '-42', "'-42"],
    ['at sign', '@SUM(A1:A2)', "'@SUM(A1:A2)"],
    ['tab', '\t=SUM(A1:A2)', "'\t=SUM(A1:A2)"],
    ['carriage return', '\r=SUM(A1:A2)', '"\'\r=SUM(A1:A2)"'],
  ])('neutralizes a leading %s formula trigger', (_label, input, expected) => {
    expect(escapeCsvCell(input)).toBe(expected)
  })

  it('escapes embedded quotes and line breaks as valid CSV', () => {
    expect(escapeCsvCell('He said "hello"')).toBe('"He said ""hello"""')
    expect(escapeCsvCell('first line\nsecond line')).toBe('"first line\nsecond line"')
    expect(escapeCsvCell('first line\r\nsecond line')).toBe('"first line\r\nsecond line"')
  })

  it('keeps numeric primitives numeric instead of formula-neutralizing them', () => {
    expect(escapeCsvCell(42)).toBe('42')
    expect(escapeCsvCell(-42)).toBe('-42')
    expect(escapeCsvCell(0)).toBe('0')

    expect(escapeCsvCell('-42')).toBe("'-42")
  })
})
