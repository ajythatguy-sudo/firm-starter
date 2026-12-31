export interface VisibilityObserver {
  observe(target: Element): void
  disconnect(): void
}

export type VisibilityObserverFactory = (
  callback: (entries: ReadonlyArray<Pick<IntersectionObserverEntry, 'isIntersecting'>>) => void,
) => VisibilityObserver | null

const defaultObserverFactory: VisibilityObserverFactory = (callback) => {
  if (typeof IntersectionObserver === 'undefined') return null
  return new IntersectionObserver(callback, { threshold: 0.25 })
}

export function observeVisibilityOnce(
  target: Element | null,
  onVisible: () => void,
  createObserver: VisibilityObserverFactory = defaultObserverFactory,
): () => void {
  if (!target) return () => undefined

  let fired = false
  let active = true
  let observer: VisibilityObserver | null = null
  observer = createObserver((entries) => {
    if (!active || fired || !entries.some((entry) => entry.isIntersecting)) return
    fired = true
    onVisible()
    observer?.disconnect()
  })

  if (!observer) return () => undefined
  observer.observe(target)
  return () => {
    active = false
    observer?.disconnect()
  }
}
