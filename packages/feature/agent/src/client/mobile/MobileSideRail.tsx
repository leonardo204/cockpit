'use client';

/**
 * The vertical bar on the trailing edge of a folded foldable's outer screen
 * (specs/mobile-ui.md §4.3, after Apple's iPhone Duo guidance): the controls
 * that sit in a top bar on an ordinary phone, stacked beside the camera and the
 * status bar so the height goes to content. Back / Close first, then the
 * prominent actions; the second group is pushed to the bottom.
 */
import type { ComponentType, ReactNode } from 'react';

export type RailItem = {
  key: string;
  icon: ComponentType<{ className?: string }>;
  /** Spoken and shown on long-press — the rail shows icons only. */
  label: string;
  onClick: () => void;
  active?: boolean;
  testId?: string;
};

function RailButton({ item }: { item: RailItem }) {
  const Icon = item.icon;
  return (
    <button
      type="button"
      onClick={item.onClick}
      aria-label={item.label}
      title={item.label}
      aria-pressed={item.active}
      data-testid={item.testId}
      className={`flex h-11 w-11 items-center justify-center rounded-xl active:bg-accent ${
        item.active ? 'bg-accent text-brand' : 'text-muted-foreground'
      }`}
    >
      <Icon className="h-5 w-5" />
    </button>
  );
}

export function MobileSideRail({ top, bottom, extra }: { top: RailItem[]; bottom?: RailItem[]; extra?: ReactNode }) {
  return (
    <nav
      className="flex w-[60px] flex-shrink-0 flex-col items-center gap-1 border-l border-border bg-card pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-[max(0.5rem,env(safe-area-inset-top))]"
      data-testid="mobile-side-rail"
    >
      {top.map((i) => (
        <RailButton key={i.key} item={i} />
      ))}
      {extra}
      <span className="flex-1" />
      {bottom?.map((i) => (
        <RailButton key={i.key} item={i} />
      ))}
    </nav>
  );
}
