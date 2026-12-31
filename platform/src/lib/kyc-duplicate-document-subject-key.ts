export function kycDuplicateDocumentSubjectKey(documentHash: string): string {
  return `kycdup:${String(documentHash ?? '').toLowerCase().slice(0, 32)}`
}
