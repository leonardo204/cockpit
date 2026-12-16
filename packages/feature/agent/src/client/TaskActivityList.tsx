'use client';

import { useEffect, useRef } from 'react';
import type { JobActivity } from './jobStore';

function clock(ms: number): string {
  if (!ms) return '';
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

/**
 * A naby task's steps — each tool call, what the agent said, each error — oldest
 * first, kept scrolled to the newest. One list for the two places that show it:
 * the conversation's task block and the Background jobs panel.
 */
export function TaskActivityList({ activity, maxHeightClass = 'max-h-64' }: { activity: readonly JobActivity[]; maxHeightClass?: string }) {
  const endRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'nearest' });
  }, [activity.length]);
  return (
    <ol className={`${maxHeightClass} overflow-auto rounded bg-muted/60 p-2 space-y-1`} data-testid="task-activity-list">
      {activity.map((a, i) => (
        <li key={i} className="flex gap-2 text-[0.625rem] leading-snug">
          <span className="shrink-0 tabular-nums text-muted-foreground">{clock(a.at)}</span>
          <span
            className={`min-w-0 break-words ${
              a.kind === 'tool' ? 'font-mono text-muted-foreground' : a.kind === 'error' ? 'text-destructive' : 'text-foreground'
            }`}
          >
            {a.kind === 'tool' ? '🔧 ' : a.kind === 'error' ? '⚠ ' : ''}
            {a.text}
          </span>
        </li>
      ))}
      <div ref={endRef} />
    </ol>
  );
}
