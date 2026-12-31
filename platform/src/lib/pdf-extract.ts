import { PDFParse } from 'pdf-parse'

export async function extractPdfText(data: Uint8Array | Buffer): Promise<string> {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data)
  const parser = new PDFParse({ data: bytes })
  try {
    const res = await parser.getText()
    return res.text || ''
  } finally {
    await parser.destroy().catch(() => {})
  }
}
