export interface CheckoutSubmissionAdmission {
  signal: AbortSignal
  isActive(): boolean
}

export interface CheckoutSubmissionLifecycle {
  begin(): CheckoutSubmissionAdmission
  invalidate(): void
}

export function createCheckoutSubmissionLifecycle(): CheckoutSubmissionLifecycle {
  let mounted = true
  let generation = 0
  let activeController: AbortController | null = null

  return {
    begin() {
      activeController?.abort()
      const controller = new AbortController()
      activeController = controller
      const submissionGeneration = ++generation

      return {
        signal: controller.signal,
        isActive: () =>
          mounted
          && generation === submissionGeneration
          && !controller.signal.aborted,
      }
    },
    invalidate() {
      mounted = false
      generation += 1
      activeController?.abort()
      activeController = null
    },
  }
}
