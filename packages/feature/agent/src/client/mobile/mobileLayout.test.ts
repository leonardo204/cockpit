import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import {
  RAIL_MIN_ASPECT,
  sideRailFor,
  MOBILE_MAX_WIDTH,
  TOUCH_MOBILE_MAX_WIDTH,
  TWO_PANE_MIN_WIDTH,
  paneModeFor,
  shouldUseMobile,
} from './mobileLayout'

/** Which screen, and how many panes (specs/mobile-ui.md §3, §4). */

const base = { coarsePointer: false, forceDesktop: false, isTopWindow: true, onMobileRoute: false }

describe('shouldUseMobile', () => {
  it('sends any narrow page to /m, as before', () => {
    expect(shouldUseMobile({ ...base, width: 390 })).toBe(true)
    expect(shouldUseMobile({ ...base, width: 767 })).toBe(true)
    expect(shouldUseMobile({ ...base, width: 768 })).toBe(false)
  })

  it('also sends a touch-first device below 1100px (unfolded foldable, iPad mini)', () => {
    expect(shouldUseMobile({ ...base, width: 800, coarsePointer: true })).toBe(true)
    expect(shouldUseMobile({ ...base, width: 1099, coarsePointer: true })).toBe(true)
    expect(shouldUseMobile({ ...base, width: 1100, coarsePointer: true })).toBe(false)
  })

  it('leaves a mouse-driven 800px desktop window on the desktop UI', () => {
    expect(shouldUseMobile({ ...base, width: 800 })).toBe(false)
  })

  it('never redirects inside an iframe, on /m, or after "use desktop"', () => {
    expect(shouldUseMobile({ ...base, width: 390, isTopWindow: false })).toBe(false)
    expect(shouldUseMobile({ ...base, width: 390, onMobileRoute: true })).toBe(false)
    expect(shouldUseMobile({ ...base, width: 390, forceDesktop: true })).toBe(false)
  })
})

describe('paneModeFor', () => {
  it('one pane on a phone, two from 600px (foldable unfolded, either way up)', () => {
    expect(paneModeFor(390)).toBe('one')
    expect(paneModeFor(599)).toBe('one')
    expect(paneModeFor(600)).toBe('two')
    expect(paneModeFor(700)).toBe('two')
    expect(paneModeFor(900)).toBe('two')
  })
})

describe('public/boot.js', () => {
  // boot.js runs before any module loads, so it restates the rule. These pin
  // the two copies to the same numbers.
  const boot = readFileSync(join(__dirname, '../../../../../../public/boot.js'), 'utf8')
  it('uses the same widths and the coarse-pointer rule', () => {
    expect(boot).toContain(`(max-width: ${MOBILE_MAX_WIDTH - 1}px)`)
    expect(boot).toContain(`(pointer: coarse) and (max-width: ${TOUCH_MOBILE_MAX_WIDTH - 1}px)`)
    expect(TWO_PANE_MIN_WIDTH).toBeLessThan(MOBILE_MAX_WIDTH)
  })
})

describe('mobile chat wiring (specs/mobile-ui.md §7–§8)', () => {
  const read = (rel: string) => readFileSync(join(__dirname, rel), 'utf8')

  it('C5: the composer has no stop button — stop lives in the strip, away from Send', () => {
    const input = read('MobileChatInput.tsx')
    expect(input).not.toContain('onStop')
    expect(read('MobileChat.tsx')).toContain('data-testid="mobile-stop"')
  })

  it('C4: a send while a turn runs joins the queue', () => {
    expect(read('MobileChat.tsx')).toMatch(/if \(isRunningRef\.current\) \{\s*queue\.enqueue\(/)
  })

  it('§8: the route injects the desktop settings, full screen', () => {
    const client = readFileSync(join(__dirname, '../../../../../../src/app/m/MobileClient.tsx'), 'utf8')
    expect(client).toContain('<SettingsModal isOpen onClose={onClose} mobile={mode}')
  })
})

describe('side rail on a folded foldable (specs/mobile-ui.md §4.3)', () => {
  it('an ordinary phone in portrait keeps its top bars', () => {
    expect(sideRailFor(393, 852)).toBe(false)
    expect(sideRailFor(375, 667)).toBe(false)
  })
  it('a wide, short one-pane screen gets the rail', () => {
    expect(sideRailFor(520, 740)).toBe(true)
    expect(sideRailFor(480, 480 / RAIL_MIN_ASPECT)).toBe(true)
  })
  it('two-pane widths never use the rail (that is the unfolded screen)', () => {
    expect(sideRailFor(700, 900)).toBe(false)
    expect(sideRailFor(852, 393)).toBe(false)
  })
  it('the CSS query matches the constants', () => {
    const src = readFileSync(join(__dirname, 'mobileLayout.ts'), 'utf8')
    expect(src).toContain('(min-aspect-ratio: 3/5)')
    expect(RAIL_MIN_ASPECT).toBe(3 / 5)
  })
})

// iOS 26 Safari frosts the strip under the status bar when the element there
// has no background of its own: the list header looked hazy while the chat
// header (bg-card) did not. Every mobile top bar padded by the top safe area
// paints its own background.
describe('mobile top bars paint their own background', () => {
  const read = (rel: string) => readFileSync(join(__dirname, rel), 'utf8');
  const bars = [
    ['MobileSessionList.tsx', read('MobileSessionList.tsx')],
    ['MobileProjectPicker.tsx', read('MobileProjectPicker.tsx')],
    ['MobileChat.tsx', read('MobileChat.tsx')],
  ] as const;
  for (const [name, src] of bars) {
    it(`${name}: the header under the status bar has bg-card`, () => {
      const header = src.match(/className="([^"]*pt-\[max\([^"]*env\(safe-area-inset-top\)[^"]*)"/);
      expect(header, name).not.toBeNull();
      expect(header![1]).toMatch(/\bbg-card\b/);
    });
  }
  it('settings header (mobile) has bg-card', () => {
    const src = readFileSync(join(__dirname, '../../../../workspace/src/client/SettingsModal.tsx'), 'utf8');
    expect(src).toMatch(/'bg-card pt-\[max\(0\.75rem,env\(safe-area-inset-top\)\)\]'/);
  });
});

describe('chat header participants scroll sideways', () => {
  it('MobileChat passes scroll to the roster inside a shrinkable bar', () => {
    const src = readFileSync(join(__dirname, 'MobileChat.tsx'), 'utf8');
    expect(src).toMatch(/className="flex min-w-0 max-w-\[66%\] shrink items-center pr-1" data-testid="mobile-roster-bar">\s*<ParticipantRoster speakingId=\{speakingId\} scroll \/>/);
  });
  it('the roster chips sit in an overflow-x-auto box only when scroll is on', () => {
    const src = readFileSync(join(__dirname, '../ParticipantRoster.tsx'), 'utf8');
    expect(src).toMatch(/scroll \? 'scrollbar-hide flex min-w-0 items-center gap-1 overflow-x-auto[^']*' : 'contents'/);
  });
});

// iPhone Duo folded: the list's rail took a column of width and its bottom
// icons sat over each project row's +. The list has no rail; its actions share
// the title row.
describe('folded list keeps its actions in the title row', () => {
  const src = readFileSync(join(__dirname, 'MobileSessionList.tsx'), 'utf8');
  it('does not render the side rail', () => {
    expect(src).not.toMatch(/<MobileSideRail\b/);
  });
  it('the title row carries new chat, theme, settings and desktop', () => {
    const bar = src.slice(src.indexOf('data-testid="mobile-list-titlebar"'));
    const row = bar.slice(0, bar.indexOf('</div>'));
    for (const needle of ['mobile-new-chat', 'toggleTheme', 'mobile-open-settings', 'onUseDesktop']) expect(row).toContain(needle);
  });
});
