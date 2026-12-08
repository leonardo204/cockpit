'use client';

// While away from the desk, the phone is notified through Telegram
// (device-handoff R23–R25). The phone page used to offer a second path — a web
// push subscribe button — which is hidden now (R24): two channels meant the
// same alert twice, or not knowing which one to turn on. Instead, the session
// list says in one line where to turn Telegram on, and only while it is off.

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { loadTelegramOn } from '../effect/agentClient';

/** Whether Telegram is on; `undefined` until known (or when it cannot be read). */
export function useTelegramOn(): boolean | undefined {
  const [on, setOn] = useState<boolean | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    void BrowserRuntime.runPromiseExit(loadTelegramOn()).then((exit) => {
      if (alive && exit._tag === 'Success') setOn(exit.value);
    });
    return () => {
      alive = false;
    };
  }, []);
  return on;
}

/**
 * The hint line. Shown only when Telegram is known to be OFF: while the status
 * is unknown it stays hidden rather than nagging a user whose channel is fine.
 */
export function MobileTelegramHint({ telegramOn }: { telegramOn: boolean | undefined }) {
  const { t } = useTranslation();
  if (telegramOn !== false) return null;
  return (
    <div
      data-testid="mobile-telegram-hint"
      className="flex-shrink-0 border-b border-border/50 px-4 py-2 text-xs text-muted-foreground"
    >
      {t('mobile.telegramOffHint')}
    </div>
  );
}
