export function escapeCsvCell(value: unknown): string {
  if (value == null) return ''
  let text = value instanceof Date ? value.toISOString() : String(value)
  if (
    typeof value !== 'number' &&
    !(value instanceof Date) &&
    /^[=+\-@\t\r]/.test(text)
  ) {
    text = `'${text}`
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`
  }
  return text
}
