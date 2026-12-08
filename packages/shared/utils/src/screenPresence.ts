// WHICH SCREEN SHOWS THE "RUN FINISHED" NOTIFICATION (browser-access R18–R20).
//
// The desktop window and any browser on naby all receive the same global-state
// push, so without a referee every one of them would raise a banner for the
// same finished run. The rule the user chose (2026-10-30): exactly ONE place
// notifies — the screen the user is looking at; if none, the desktop app.
//
// Each screen reports its own state (focused + visible, and for a browser
// whether it may show notifications). The server keeps the reports and every
// screen asks the same question with the same data, so they all agree on one
// answer without talking to each other. Pure: no clock, no I/O.

/**
 * `mobile` is the phone page (`/m`, device-handoff R3). It renders every run's
 * state live in its session list, so it needs no notification permission to
 * count: while the user is looking at the phone, the office PC must not raise
 * its own banner for them.
 */
export type ScreenKind = 'app' | 'browser' | 'mobile';

export function isScreenKind(v: unknown): v is ScreenKind {
  return v === 'app' || v === 'browser' || v === 'mobile';
}

/** A browser's Notification.permission; the app has its own channel. */
export type ScreenNotifyPermission = 'granted' | 'denied' | 'default';

export interface ScreenReport {
  screenId: string;
  kind: ScreenKind;
  /** Focused AND visible right now. */
  active: boolean;
  /** Browsers only. A browser without permission can never be picked (R20). */
  permission?: ScreenNotifyPermission;
}

export interface ScreenEntry extends ScreenReport {
  /** When this screen last reported anything (epoch ms). */
  lastSeenAt: number;
  /** When it last went from inactive to active; 0 = never active. */
  activeSince: number;
}

/** A screen that has not reported for this long is gone (closed tab, slept
 *  laptop, killed browser) and is no longer a candidate. */
export const SCREEN_PRESENCE_TTL_MS = 60_000;
/** How often a screen re-reports while open, well inside the TTL. */
export const SCREEN_PRESENCE_HEARTBEAT_MS = 20_000;

export const SCREEN_ID_MAX = 64;

/** Validate a report from the wire. Returns undefined for anything malformed. */
export function parseScreenReport(raw: unknown): ScreenReport | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  if (typeof r.screenId !== 'string' || r.screenId.length === 0 || r.screenId.length > SCREEN_ID_MAX) {
    return undefined;
  }
  if (!isScreenKind(r.kind)) return undefined;
  if (typeof r.active !== 'boolean') return undefined;
  const permission =
    r.permission === 'granted' || r.permission === 'denied' || r.permission === 'default'
      ? r.permission
      : undefined;
  return {
    screenId: r.screenId,
    kind: r.kind,
    active: r.active,
    ...(permission ? { permission } : {}),
  };
}

/** Fold one report into the registry. Returns a new map; drops expired screens. */
export function recordScreenReport(
  registry: ReadonlyMap<string, ScreenEntry>,
  report: ScreenReport,
  now: number,
): Map<string, ScreenEntry> {
  const next = pruneScreens(registry, now);
  const prev = next.get(report.screenId);
  const becameActive = report.active && !(prev?.active ?? false);
  next.set(report.screenId, {
    ...report,
    lastSeenAt: now,
    activeSince: becameActive ? now : report.active ? (prev?.activeSince ?? now) : (prev?.activeSince ?? 0),
  });
  return next;
}

export function pruneScreens(
  registry: ReadonlyMap<string, ScreenEntry>,
  now: number,
): Map<string, ScreenEntry> {
  const next = new Map<string, ScreenEntry>();
  for (const [id, e] of registry) if (now - e.lastSeenAt < SCREEN_PRESENCE_TTL_MS) next.set(id, e);
  return next;
}

function canNotify(e: ScreenEntry): boolean {
  return e.kind === 'app' || e.kind === 'mobile' || e.permission === 'granted';
}

/**
 * The one screen that notifies: the most recently activated screen that is
 * active and able to notify. `'app'` when there is none — the desktop app then
 * shows the OS notification, as it always did (R18 third bullet, R20).
 */
export function pickNotifier(registry: ReadonlyMap<string, ScreenEntry>, now: number): string | 'app' {
  let best: ScreenEntry | undefined;
  for (const e of pruneScreens(registry, now).values()) {
    if (!e.active || !canNotify(e)) continue;
    if (!best || e.activeSince > best.activeSince) best = e;
  }
  if (!best || best.kind === 'app') return 'app';
  return best.screenId;
}

/** Should THIS screen notify? Every screen asks with the same registry. */
export function shouldScreenNotify(
  registry: ReadonlyMap<string, ScreenEntry>,
  screen: { screenId: string; kind: ScreenKind },
  now: number,
): boolean {
  const pick = pickNotifier(registry, now);
  return pick === 'app' ? screen.kind === 'app' : pick === screen.screenId;
}
