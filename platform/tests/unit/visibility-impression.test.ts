import { describe, expect, it, vi } from 'vitest'
import {
  observeVisibilityOnce,
  type VisibilityObserverFactory,
} from '../../src/lib/visibility-impression'

describe('visibility-gated impressions', () => {
  it('does not count a mount or a non-intersecting entry', () => {
    const onVisible = vi.fn()
    const observe = vi.fn()
    const disconnect = vi.fn()
    let emit: ((entries: Array<{ isIntersecting: boolean }>) => void) | null = null
    const factory: VisibilityObserverFactory = (callback) => {
      emit = callback
      return { observe, disconnect }
    }
    const target = {} as Element

    observeVisibilityOnce(target, onVisible, factory)

    expect(observe).toHaveBeenCalledWith(target)
    expect(onVisible).not.toHaveBeenCalled()
    emit?.([{ isIntersecting: false }])
    expect(onVisible).not.toHaveBeenCalled()
  })

  it('counts the first intersection once and disconnects', () => {
    const onVisible = vi.fn()
    const disconnect = vi.fn()
    let emit: ((entries: Array<{ isIntersecting: boolean }>) => void) | null = null
    const factory: VisibilityObserverFactory = (callback) => {
      emit = callback
      return { observe: vi.fn(), disconnect }
    }

    observeVisibilityOnce({} as Element, onVisible, factory)
    emit?.([{ isIntersecting: true }])
    emit?.([{ isIntersecting: true }])

    expect(onVisible).toHaveBeenCalledTimes(1)
    expect(disconnect).toHaveBeenCalled()
  })

  it('disconnects during component cleanup before visibility', () => {
    const disconnect = vi.fn()
    const onVisible = vi.fn()
    let emit: ((entries: Array<{ isIntersecting: boolean }>) => void) | null = null
    const cleanup = observeVisibilityOnce(
      {} as Element,
      onVisible,
      (callback) => {
        emit = callback
        return { observe: vi.fn(), disconnect }
      },
    )

    cleanup()
    expect(disconnect).toHaveBeenCalledTimes(1)
    emit?.([{ isIntersecting: true }])
    expect(onVisible).not.toHaveBeenCalled()
  })
})
