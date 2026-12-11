/**
 * WHICH SCREEN, AND HOW MANY PANES (specs/mobile-ui.md §3, §4).
 *
 * Two questions, answered from the viewport and never from a device name:
 *
 *   1. Does this page get the mobile app (/m)? Decided ONCE, before first paint,
 *      by public/boot.js — which cannot import this module, so it repeats the
 *      rule; `mobileLayout.test.ts` checks the two agree on every constant.
 *   2. Inside /m, one pane or two? Re-decided whenever the width changes, so a
 *      foldable switches the moment it is folded or unfolded.
 */
import { useEffect, useState } from 'react'

/** Below this width every non-desktop-app page gets /m (the original rule). */
export const MOBILE_MAX_WIDTH = 768
/** A touch-first device below this width also gets /m: an unfolded foldable,
 *  an iPad mini. A mouse-driven narrow desktop window does not. */
export const TOUCH_MOBILE_MAX_WIDTH = 1100
/** At and above this width /m shows the list and the chat side by side. */
export const TWO_PANE_MIN_WIDTH = 600

export type MobileEntryInput = {
  width: number
  /** `(pointer: coarse)` — touch is the primary input. */
  coarsePointer: boolean
  /** The user chose "use desktop" on /m. */
  forceDesktop: boolean
  /** False inside an iframe (the desktop shell embeds /project). */
  isTopWindow: boolean
  onMobileRoute: boolean
}

/** Should this page be sent to /m? Mirrors public/boot.js. */
export function shouldUseMobile(i: MobileEntryInput): boolean {
  if (!i.isTopWindow || i.onMobileRoute || i.forceDesktop) return false
  if (i.width < MOBILE_MAX_WIDTH) return true
  return i.coarsePointer && i.width < TOUCH_MOBILE_MAX_WIDTH
}

export type PaneMode = 'one' | 'two'

export function paneModeFor(width: number): PaneMode {
  return width >= TWO_PANE_MIN_WIDTH ? 'two' : 'one'
}

const TWO_PANE_QUERY = `(min-width: ${TWO_PANE_MIN_WIDTH}px)`

/** The current pane mode, updated live as the viewport changes (fold/unfold, rotate). */
export function usePaneMode(): PaneMode {
  const [mode, setMode] = useState<PaneMode>(() =>
    typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia(TWO_PANE_QUERY).matches
        ? 'two'
        : 'one'
      : 'one',
  )
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return
    const mq = window.matchMedia(TWO_PANE_QUERY)
    const update = () => setMode(mq.matches ? 'two' : 'one')
    update()
    mq.addEventListener('change', update)
    return () => mq.removeEventListener('change', update)
  }, [])
  return mode
}

/**
 * THE FOLDED (OUTER) SCREEN OF A FOLDABLE (specs/mobile-ui.md §4.3). It is
 * wider and shorter than an ordinary phone, so — following Apple's guidance for
 * iPhone Duo — the bars move from the top to a vertical rail on the trailing
 * edge, beside the camera and status bar, and the height goes to content.
 *
 * Decided by shape, not by device: a one-pane width whose width/height ratio is
 * at least RAIL_MIN_ASPECT. An ordinary phone in portrait is ~0.46 and keeps
 * its top bars; anything at TWO_PANE_MIN_WIDTH or wider is two-pane instead.
 */
export const RAIL_MIN_ASPECT = 0.6

export function sideRailFor(width: number, height: number): boolean {
  return width < TWO_PANE_MIN_WIDTH && height > 0 && width / height >= RAIL_MIN_ASPECT
}

const SIDE_RAIL_QUERY = `(max-width: ${TWO_PANE_MIN_WIDTH - 1}px) and (min-aspect-ratio: 3/5)`

/** Whether the bars sit in a side rail, updated live (fold/unfold, rotate). */
export function useSideRail(): boolean {
  const [rail, setRail] = useState<boolean>(() =>
    typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(SIDE_RAIL_QUERY).matches : false,
  )
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return
    const mq = window.matchMedia(SIDE_RAIL_QUERY)
    const update = () => setRail(mq.matches)
    update()
    mq.addEventListener('change', update)
    return () => mq.removeEventListener('change', update)
  }, [])
  return rail
}
