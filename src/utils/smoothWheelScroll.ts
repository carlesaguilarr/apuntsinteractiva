type ScrollTarget = Window | HTMLElement

interface TargetAnimationState {
  target: ScrollTarget
  currentY: number
  targetY: number
  lastAppliedY: number
  rafId: number
  lastFrameTime: number
}

interface WheelDeviceDetectorState {
  mode: 'unknown' | 'trackpad' | 'mouse'
  lastEventTime: number
}

type WheelEventWithLegacyDelta = WheelEvent & {
  wheelDeltaY?: number
}

const SCROLL_DAMPING = 7.5
const INITIAL_FRAME_DT = 1 / 80
const LINE_HEIGHT_PX = 34
const STOP_THRESHOLD_PX = 0.35
const EXTERNAL_SCROLL_TOLERANCE_PX = 3
const TRACKPAD_GESTURE_HOLD_MS = 85
const GESTURE_RESET_MS = 140

const NAVIGATION_KEYS = new Set([
  ' ',
  'PageUp',
  'PageDown',
  'Home',
  'End',
  'ArrowUp',
  'ArrowDown',
])

const activeAnimations = new Map<ScrollTarget, TargetAnimationState>()

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function getScrollTop(target: ScrollTarget): number {
  if (target instanceof HTMLElement) {
    return target.scrollTop
  }
  return window.scrollY || document.documentElement.scrollTop || 0
}

function getMaxScrollTop(target: ScrollTarget): number {
  if (target instanceof HTMLElement) {
    return Math.max(0, target.scrollHeight - target.clientHeight)
  }
  const doc = document.documentElement
  return Math.max(0, doc.scrollHeight - window.innerHeight)
}

function applyScrollTop(target: ScrollTarget, top: number): void {
  if (target instanceof HTMLElement) {
    target.scrollTo({ top, behavior: 'instant' })
    return
  }
  window.scrollTo({ top, behavior: 'instant' })
}

function isDocumentScrollLocked(): boolean {
  const docOverflowY = window.getComputedStyle(document.documentElement).overflowY
  const bodyOverflowY = window.getComputedStyle(document.body).overflowY
  return docOverflowY === 'hidden' || bodyOverflowY === 'hidden'
}

function normalizeWheelDeltaY(event: WheelEvent, target: ScrollTarget): number {
  if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) {
    return event.deltaY * LINE_HEIGHT_PX
  }
  if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) {
    const viewportHeight =
      target instanceof HTMLElement ? target.clientHeight : window.innerHeight
    return event.deltaY * Math.max(200, viewportHeight * 0.85)
  }
  return event.deltaY
}

function canTargetScrollInDirection(target: ScrollTarget, deltaY: number): boolean {
  const maxScroll = getMaxScrollTop(target)
  if (maxScroll <= 1) return false

  const active = activeAnimations.get(target)
  const referenceY = active ? active.targetY : getScrollTop(target)

  if (deltaY < 0) return referenceY > 0.5
  if (deltaY > 0) return referenceY < maxScroll - 0.5
  return false
}

function resolveScrollTarget(
  eventTarget: EventTarget | null,
  rawDeltaY: number,
): ScrollTarget | null {
  let node: HTMLElement | null =
    eventTarget instanceof HTMLElement
      ? eventTarget
      : eventTarget instanceof Node
        ? eventTarget.parentElement
        : null

  while (node && node !== document.documentElement && node !== document.body) {
    const isModalBoundary = node.getAttribute('aria-modal') === 'true'

    if (!(node instanceof HTMLSelectElement)) {
      const style = window.getComputedStyle(node)
      const overflowY = style.overflowY
      const isScrollableStyle =
        overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay'

      if (isScrollableStyle && node.scrollHeight > node.clientHeight + 1) {
        if (canTargetScrollInDirection(node, rawDeltaY)) {
          return node
        }
        if (
          style.overscrollBehaviorY === 'contain' ||
          style.overscrollBehaviorY === 'none'
        ) {
          return null
        }
      }
    }

    // Do not leak wheel scrolling into the background document behind a modal dialog.
    if (isModalBoundary) {
      return null
    }

    node = node.parentElement
  }

  if (isDocumentScrollLocked()) {
    return null
  }

  return canTargetScrollInDirection(window, rawDeltaY) ? window : null
}

function detectWheelDevice(
  event: WheelEvent,
  detector: WheelDeviceDetectorState,
  now: number,
): 'mouse' | 'trackpad' {
  const dt = now - detector.lastEventTime
  if (dt > GESTURE_RESET_MS) {
    detector.mode = 'unknown'
  }
  detector.lastEventTime = now

  // Precision trackpads always emit pixel deltas; line/page deltas come from discrete wheels.
  if (event.deltaMode !== WheelEvent.DOM_DELTA_PIXEL) {
    detector.mode = 'mouse'
    return 'mouse'
  }

  const absY = Math.abs(event.deltaY)
  const absX = Math.abs(event.deltaX)
  const wheelDeltaY = (event as WheelEventWithLegacyDelta).wheelDeltaY

  const isMultipleOf120 =
    typeof wheelDeltaY === 'number' &&
    wheelDeltaY !== 0 &&
    wheelDeltaY % 120 === 0

  // Strong trackpad signals:
  // - Any concurrent horizontal component (2D two-finger gesture)
  // - Micro pixel increments (< 18px) that aren't 120-aligned wheel notches
  const hasTrackpadSignal = absX > 0 || (!isMultipleOf120 && absY > 0 && absY < 18)

  if (hasTrackpadSignal) {
    detector.mode = 'trackpad'
    return 'trackpad'
  }

  // Keep mid-swipe peak frames of an active trackpad gesture native.
  if (detector.mode === 'trackpad' && dt < TRACKPAD_GESTURE_HOLD_MS) {
    return 'trackpad'
  }

  // Single-axis discrete step (standard notched wheels, non-120/percent-based/high-res wheels).
  if (isMultipleOf120 || absY >= 18) {
    detector.mode = 'mouse'
    return 'mouse'
  }

  detector.mode = 'trackpad'
  return 'trackpad'
}

function startAnimationLoop(state: TargetAnimationState): void {
  const stepFrame = (now: number) => {
    const current = activeAnimations.get(state.target)
    if (current !== state) return

    if (state.target instanceof HTMLElement && !state.target.isConnected) {
      activeAnimations.delete(state.target)
      return
    }

    const actualY = getScrollTop(state.target)
    if (Math.abs(actualY - state.lastAppliedY) > EXTERNAL_SCROLL_TOLERANCE_PX) {
      activeAnimations.delete(state.target)
      return
    }

    const maxScroll = getMaxScrollTop(state.target)
    state.targetY = clamp(state.targetY, 0, maxScroll)

    const dt =
      state.lastFrameTime === 0
        ? INITIAL_FRAME_DT
        : Math.min(Math.max((now - state.lastFrameTime) / 1000, 0.001), 0.05)
    state.lastFrameTime = now

    const diff = state.targetY - state.currentY
    if (Math.abs(diff) <= STOP_THRESHOLD_PX) {
      applyScrollTop(state.target, state.targetY)
      activeAnimations.delete(state.target)
      return
    }

    const factor = 1 - Math.exp(-SCROLL_DAMPING * dt)
    const nextY = state.currentY + diff * factor
    state.currentY = nextY

    applyScrollTop(state.target, nextY)
    state.lastAppliedY = getScrollTop(state.target)

    if (
      (state.targetY <= 0 && state.lastAppliedY <= 0 && nextY <= 0.25) ||
      (state.targetY >= maxScroll &&
        state.lastAppliedY >= maxScroll - 0.5 &&
        nextY >= maxScroll - 0.25)
    ) {
      applyScrollTop(state.target, state.targetY)
      activeAnimations.delete(state.target)
      return
    }

    state.rafId = window.requestAnimationFrame(stepFrame)
  }

  state.rafId = window.requestAnimationFrame(stepFrame)
}

/**
 * Cancels all in-progress smooth wheel scroll animations.
 */
export function cancelSmoothWheelScroll(): void {
  for (const state of activeAnimations.values()) {
    if (state.rafId) {
      window.cancelAnimationFrame(state.rafId)
    }
  }
  activeAnimations.clear()
}

/**
 * Smooths discrete mouse wheel scrolling using frame-rate-independent exponential
 * damping while keeping laptop trackpad, keyboard, and programmatic scrolling native.
 */
export function installSmoothWheelScroll(): () => void {
  if (typeof window === 'undefined') {
    return () => {}
  }

  const reducedMotionQuery =
    typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : null

  const detector: WheelDeviceDetectorState = {
    mode: 'unknown',
    lastEventTime: 0,
  }

  const handleWheel = (event: WheelEvent) => {
    if (event.defaultPrevented || reducedMotionQuery?.matches) {
      return
    }

    // Preserve browser pinch/Ctrl zoom, horizontal wheels, and Shift+wheel horizontal scroll.
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.deltaY === 0) {
      return
    }
    if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
      return
    }

    const now = performance.now()
    const device = detectWheelDevice(event, detector, now)
    if (device === 'trackpad') {
      cancelSmoothWheelScroll()
      return
    }

    const target = resolveScrollTarget(event.target, event.deltaY)
    if (!target) {
      return
    }

    const deltaPx = normalizeWheelDeltaY(event, target)
    if (deltaPx === 0) {
      return
    }

    event.preventDefault()

    const actualY = getScrollTop(target)
    const maxScroll = getMaxScrollTop(target)
    let state = activeAnimations.get(target)

    if (
      state &&
      Math.abs(actualY - state.lastAppliedY) > EXTERNAL_SCROLL_TOLERANCE_PX
    ) {
      window.cancelAnimationFrame(state.rafId)
      activeAnimations.delete(target)
      state = undefined
    }

    if (!state) {
      state = {
        target,
        currentY: actualY,
        targetY: clamp(actualY + deltaPx, 0, maxScroll),
        lastAppliedY: actualY,
        rafId: 0,
        lastFrameTime: 0,
      }
      activeAnimations.set(target, state)
      startAnimationLoop(state)
      return
    }

    const remaining = state.targetY - state.currentY
    if (remaining !== 0 && Math.sign(deltaPx) !== Math.sign(remaining)) {
      state.targetY = clamp(state.currentY + deltaPx, 0, maxScroll)
    } else {
      state.targetY = clamp(state.targetY + deltaPx, 0, maxScroll)
    }
  }

  const handleReducedMotionChange = (event: MediaQueryListEvent) => {
    if (event.matches) {
      cancelSmoothWheelScroll()
    }
  }

  const handlePointerDown = () => {
    cancelSmoothWheelScroll()
  }

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return
    if (NAVIGATION_KEYS.has(event.key)) {
      cancelSmoothWheelScroll()
    }
  }

  window.addEventListener('wheel', handleWheel, { passive: false })
  window.addEventListener('pointerdown', handlePointerDown, { passive: true })
  window.addEventListener('keydown', handleKeyDown, { passive: true })
  window.addEventListener('hashchange', cancelSmoothWheelScroll)
  window.addEventListener('popstate', cancelSmoothWheelScroll)
  reducedMotionQuery?.addEventListener('change', handleReducedMotionChange)

  return () => {
    cancelSmoothWheelScroll()
    window.removeEventListener('wheel', handleWheel)
    window.removeEventListener('pointerdown', handlePointerDown)
    window.removeEventListener('keydown', handleKeyDown)
    window.removeEventListener('hashchange', cancelSmoothWheelScroll)
    window.removeEventListener('popstate', cancelSmoothWheelScroll)
    reducedMotionQuery?.removeEventListener('change', handleReducedMotionChange)
  }
}
