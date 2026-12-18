'use client';

import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { useEscToClose } from '@cockpit/shared-ui';
import { loadNabyStats } from './effect/agentClient';
import {
  buckets,
  fmtCount,
  fmtTokens,
  fmtUsd,
  modelColors,
  modelLabel,
  type TimeRange,
  type UsageStats,
} from './usageStatsView';

interface TokenStatsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

// ─── Charts ───

interface BarChartData {
  labels: string[];
  datasets: { label: string; data: number[]; color: string }[];
}

function BarChart({ data, height = 200, formatValue = fmtTokens, integer = false }: { data: BarChartData; height?: number; formatValue?: (n: number) => string; integer?: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [tooltip, setTooltip] = useState<{ x: number; y: number; content: string } | null>(null);
  const barsRef = useRef<{ x: number; y: number; w: number; h: number; label: string; value: number; dataset: string; color: string }[]>([]);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const dpr = window.devicePixelRatio || 1;
    const rect = container.getBoundingClientRect();
    const width = rect.width;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;

    const ctx = canvas.getContext('2d')!;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, width, height);

    const { labels, datasets } = data;
    if (labels.length === 0) return;

    const paddingLeft = 50;
    const paddingRight = 12;
    const paddingTop = 8;
    const paddingBottom = 28;
    const chartW = width - paddingLeft - paddingRight;
    const chartH = height - paddingTop - paddingBottom;

    // Compute total max per group (stacked)
    const groupTotals = labels.map((_, i) => datasets.reduce((s, ds) => s + ds.data[i], 0));
    const maxVal = Math.max(1, ...groupTotals);

    // Y-axis ticks
    const tickCount = 4;
    // A count (turns) gets whole-number ticks: 10 / 4 would label 2.5 as "3".
    const niceMax = integer ? Math.max(tickCount, Math.ceil(getNiceMax(maxVal) / tickCount) * tickCount) : getNiceMax(maxVal);
    ctx.fillStyle = getComputedStyle(canvas).getPropertyValue('color') || '#888';
    ctx.font = '10px ui-monospace, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';

    for (let i = 0; i <= tickCount; i++) {
      const val = (niceMax / tickCount) * i;
      const y = paddingTop + chartH - (val / niceMax) * chartH;
      ctx.fillText(formatValue(val), paddingLeft - 6, y);
      // grid line
      ctx.strokeStyle = getCssVar(canvas, '--border') || '#333';
      ctx.lineWidth = 0.5;
      ctx.beginPath();
      ctx.moveTo(paddingLeft, y);
      ctx.lineTo(paddingLeft + chartW, y);
      ctx.stroke();
    }

    // Bars
    const groupW = chartW / labels.length;
    const barW = Math.max(4, Math.min(groupW * 0.6, 32));
    const bars: typeof barsRef.current = [];

    labels.forEach((label, i) => {
      const x = paddingLeft + i * groupW + (groupW - barW) / 2;
      let cumY = 0;

      datasets.forEach(ds => {
        const val = ds.data[i];
        if (val <= 0) return;
        const barH = (val / niceMax) * chartH;
        const y = paddingTop + chartH - cumY - barH;

        ctx.fillStyle = ds.color;
        roundRect(ctx, x, y, barW, barH, 2);

        bars.push({ x, y, w: barW, h: barH, label, value: val, dataset: ds.label, color: ds.color });
        cumY += barH;
      });

      // X label
      ctx.fillStyle = getComputedStyle(canvas).getPropertyValue('color') || '#888';
      ctx.font = '9px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      // Show every Nth label when there are too many
      const step = labels.length > 20 ? Math.ceil(labels.length / 15) : 1;
      if (i % step === 0) {
        ctx.fillText(label, x + barW / 2, paddingTop + chartH + 6);
      }
    });

    barsRef.current = bars;
  }, [data, height, formatValue, integer]);

  useEffect(() => {
    draw();
    const obs = new ResizeObserver(() => draw());
    if (containerRef.current) obs.observe(containerRef.current);
    return () => obs.disconnect();
  }, [draw]);

  const handleMouseMove = useCallback((e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;

    // Find bar under mouse
    const hit = barsRef.current.find(b => mx >= b.x && mx <= b.x + b.w && my >= b.y && my <= b.y + b.h);
    if (hit) {
      setTooltip({ x: e.clientX - rect.left, y: hit.y - 4, content: `${hit.label} · ${hit.dataset}: ${formatValue(hit.value)}` });
    } else {
      setTooltip(null);
    }
  }, [formatValue]);

  return (
    <div ref={containerRef} className="relative w-full text-muted-foreground">
      <canvas
        ref={canvasRef}
        className="w-full"
        style={{ height }}
        onMouseMove={handleMouseMove}
        onMouseLeave={() => setTooltip(null)}
      />
      {tooltip && (
        <div
          className="absolute pointer-events-none bg-popover text-popover-foreground text-[0.714rem] px-2 py-1 rounded shadow-lg border border-border whitespace-nowrap z-10"
          style={{ left: tooltip.x, top: tooltip.y, transform: 'translate(-50%, -100%)' }}
        >
          {tooltip.content}
        </div>
      )}
    </div>
  );
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  if (h < 1) return;
  r = Math.min(r, h / 2, w / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.fill();
}

function getNiceMax(val: number): number {
  if (val <= 0) return 1;
  const mag = Math.pow(10, Math.floor(Math.log10(val)));
  const norm = val / mag;
  if (norm <= 1) return mag;
  if (norm <= 2) return 2 * mag;
  if (norm <= 5) return 5 * mag;
  return 10 * mag;
}

function getCssVar(el: HTMLElement, name: string): string {
  return getComputedStyle(el).getPropertyValue(name).trim();
}

// ─── Hourly activity heatmap bar ───

function HourHeatmap({ hourCounts }: { hourCounts: Record<string, number> }) {
  const { t } = useTranslation();
  const max = Math.max(1, ...Object.values(hourCounts));
  const hours = Array.from({ length: 24 }, (_, i) => i);

  return (
    <div>
      <h3 className="text-xs font-medium text-muted-foreground mb-2">{t('tokenStats.activeHours')}</h3>
      <div className="flex gap-[2px] items-end h-16">
        {hours.map(h => {
          const count = hourCounts[String(h)] || 0;
          const ratio = count / max;
          return (
            <div key={h} className="flex-1 flex flex-col items-center gap-0.5" title={t('tokenStats.hourSessions', { h, count })}>
              <div
                className="w-full rounded-sm transition-all"
                style={{
                  height: `${Math.max(2, ratio * 48)}px`,
                  backgroundColor: ratio > 0 ? `rgba(59, 130, 246, ${0.2 + ratio * 0.8})` : 'var(--muted)',
                }}
              />
              {h % 3 === 0 && (
                <span className="text-[0.571rem] text-muted-foreground">{h}</span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ─── Main component ───

/**
 * The usage page (2026-12-18 rewrite, see server/api/nabyStats.ts). Every
 * dollar is the server's API-price figure; a Claude sign-in turn is shown as
 * what it would cost on the API, and the card says how much was actually
 * charged. Bars run on a continuous time axis.
 */
export function TokenStatsModal({ isOpen, onClose }: TokenStatsModalProps) {
  const { t } = useTranslation();
  const [stats, setStats] = useState<UsageStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [timeRange, setTimeRange] = useState<TimeRange>('day');
  const [modelChartMode, setModelChartMode] = useState<'cost' | 'tokens'>('cost');

  useEffect(() => {
    if (!isOpen) return;
    queueMicrotask(() => setLoading(true));
    BrowserRuntime.runPromiseExit(loadNabyStats()).then((exit) => {
      if (exit._tag === 'Success') {
        const data = exit.value as { error?: unknown; totals?: unknown };
        // An old server answers in the previous shape; show nothing rather than garbage.
        if (!data.error && data.totals) queueMicrotask(() => setStats(data as unknown as UsageStats));
      }
      queueMicrotask(() => setLoading(false));
    });
  }, [isOpen]);

  const models = stats?.models ?? [];
  const colors = useMemo(() => modelColors(models.map((m) => m.id)), [models]);
  const totalCost = stats?.totals.equivalentUsd ?? 0;

  const series = useMemo(() => buckets(stats?.days ?? [], timeRange, new Date()), [stats, timeRange]);

  const activityChart = useMemo(
    () => ({
      labels: series.map((b) => b.label),
      datasets: [{ label: t('tokenStats.messages'), data: series.map((b) => b.turns), color: '#3b82f6' }],
    }),
    [series, t],
  );

  const modelChart = useMemo(
    () => ({
      labels: series.map((b) => b.label),
      datasets: models.map((m) => ({
        label: modelLabel(m.id),
        data: series.map((b) => {
          const v = b.models[m.id];
          return v ? (modelChartMode === 'cost' ? v.costUsd : v.tokens) : 0;
        }),
        color: colors[m.id] ?? '#94a3b8',
      })),
    }),
    [series, models, colors, modelChartMode],
  );

  useEscToClose(onClose, isOpen);

  if (!isOpen) return null;

  const rangeButtons: { key: TimeRange; label: string }[] = [
    { key: 'day', label: t('tokenStats.day') },
    { key: 'week', label: t('tokenStats.week') },
    { key: 'month', label: t('tokenStats.month') },
  ];
  const totals = stats?.totals;
  const floor = totals && totals.unpricedTurns > 0 ? '+' : '';
  const sumOf = (f: (m: (typeof models)[number]) => number) => models.reduce((s, m) => s + f(m), 0);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div className="absolute inset-0 bg-black/50" onClick={onClose} />
      <div className="relative bg-card rounded-xl shadow-xl w-full max-w-4xl mx-4 max-h-[90vh] flex flex-col overflow-hidden" data-testid="usage-stats">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-3 border-b border-border flex-shrink-0">
          <div className="flex items-center gap-3">
            <h2 className="text-sm font-medium text-foreground">{t('tokenStats.title')}</h2>
            <Segmented
              value={timeRange}
              options={rangeButtons.map((b) => ({ value: b.key, label: b.label }))}
              onChange={setTimeRange}
            />
          </div>
          <button onClick={onClose} className="p-1 text-muted-foreground hover:text-foreground hover:bg-accent rounded transition-colors" aria-label={t('common.close')}>
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
          {loading ? (
            <div className="text-center text-muted-foreground py-12">{t('common.loading')}</div>
          ) : !stats || !totals || totals.turns === 0 ? (
            <div className="text-center text-muted-foreground py-12">{t('tokenStats.notFound')}</div>
          ) : (
            <>
              {/* Overview */}
              <div>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                  <StatCard label={t('tokenStats.totalSessions')} value={fmtCount(totals.sessions)} />
                  <StatCard label={t('tokenStats.totalMessages')} value={fmtCount(totals.turns)} />
                  <StatCard
                    label={t('tokenStats.apiEquivalent')}
                    value={`${fmtUsd(totals.equivalentUsd)}${floor}`}
                    sub={
                      totals.meteredUsd > 0
                        ? t('tokenStats.actuallyCharged', { amount: fmtUsd(totals.meteredUsd) })
                        : t('tokenStats.nothingCharged')
                    }
                    highlight
                  />
                  <StatCard label={t('tokenStats.last30Days')} value={`${fmtUsd(totals.last30Usd)}${floor}`} sub={t('tokenStats.apiEquivalentShort')} />
                  <StatCard
                    label={t('tokenStats.recordedSince')}
                    value={totals.firstAt ? new Date(totals.firstAt).toLocaleDateString() : '-'}
                  />
                </div>
                <p className="mt-2 text-[0.714rem] text-muted-foreground" data-testid="usage-stats-note">
                  {t('tokenStats.costNote', { asOf: stats.pricesAsOf })}
                  {totals.unpricedTurns > 0 ? ` ${t('tokenStats.unpricedNote', { count: totals.unpricedTurns })}` : ''}
                </p>
              </div>

              {/* Activity */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <h3 className="text-xs font-medium text-muted-foreground">{t('tokenStats.activityTrend')}</h3>
                  <Legend items={[{ label: t('tokenStats.messages'), color: '#3b82f6' }]} />
                </div>
                <div className="border border-border rounded-lg p-3 bg-muted/20">
                  <BarChart data={activityChart} height={160} formatValue={fmtCount} integer />
                </div>
              </div>

              {/* By model */}
              <div>
                <div className="flex items-center gap-2 mb-2">
                  <h3 className="text-xs font-medium text-muted-foreground whitespace-nowrap">{t('tokenStats.byModel')}</h3>
                  <Segmented
                    value={modelChartMode}
                    options={[
                      { value: 'cost', label: t('tokenStats.apiEquivalentShort') },
                      { value: 'tokens', label: t('tokenStats.tokenUsage') },
                    ]}
                    onChange={setModelChartMode}
                  />
                </div>
                <Legend items={models.map((m) => ({ label: modelLabel(m.id), color: colors[m.id] ?? '#94a3b8' }))} wrap />
                <div className="mt-2 border border-border rounded-lg p-3 bg-muted/20">
                  <BarChart data={modelChart} height={180} formatValue={modelChartMode === 'cost' ? fmtUsd : fmtTokens} />
                </div>
              </div>

              {/* Model table */}
              <div>
                <h3 className="text-xs font-medium text-muted-foreground mb-2">{t('tokenStats.modelCostDetail')}</h3>
                <div className="border border-border rounded-lg overflow-x-auto">
                  <table className="w-full text-xs tabular-nums" data-testid="usage-stats-table">
                    <thead>
                      <tr className="bg-muted/50 text-muted-foreground">
                        <th className="text-left px-3 py-2 font-medium">{t('tokenStats.model')}</th>
                        <th className="text-right px-3 py-2 font-medium">{t('tokenStats.messages')}</th>
                        <th className="text-right px-3 py-2 font-medium">{t('tokenStats.input')}</th>
                        <th className="text-right px-3 py-2 font-medium">{t('tokenStats.cacheRead')}</th>
                        <th className="text-right px-3 py-2 font-medium">{t('tokenStats.output')}</th>
                        <th className="text-right px-3 py-2 font-medium">{t('tokenStats.share')}</th>
                        <th className="text-right px-3 py-2 font-medium">{t('tokenStats.apiEquivalentShort')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {models.map((m) => (
                        <tr key={m.id} className="border-t border-border">
                          <td className="px-3 py-2 text-foreground">
                            <span className="inline-flex items-center gap-1.5 whitespace-nowrap" title={m.id}>
                              <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ backgroundColor: colors[m.id] ?? '#94a3b8' }} />
                              {modelLabel(m.id)}
                            </span>
                          </td>
                          <td className="px-3 py-2 text-right text-muted-foreground">{fmtCount(m.turns)}</td>
                          <td className="px-3 py-2 text-right text-muted-foreground">{fmtTokens(m.freshInputTokens)}</td>
                          <td className="px-3 py-2 text-right text-muted-foreground">{fmtTokens(m.cachedInputTokens)}</td>
                          <td className="px-3 py-2 text-right text-muted-foreground">{fmtTokens(m.outputTokens)}</td>
                          <td className="px-3 py-2 text-right text-muted-foreground">
                            {m.costUsd !== null && totalCost > 0 ? `${((m.costUsd / totalCost) * 100).toFixed(1)}%` : '-'}
                          </td>
                          <td className="px-3 py-2 text-right font-medium text-foreground whitespace-nowrap">
                            {m.costUsd === null ? (
                              <span className="font-normal text-muted-foreground">{t('tokenStats.noPrice')}</span>
                            ) : (
                              fmtUsd(m.costUsd)
                            )}
                          </td>
                        </tr>
                      ))}
                      <tr className="border-t-2 border-border bg-muted/30">
                        <td className="px-3 py-2 font-medium text-foreground">{t('tokenStats.total')}</td>
                        <td className="px-3 py-2 text-right text-muted-foreground">{fmtCount(totals.turns)}</td>
                        <td className="px-3 py-2 text-right text-muted-foreground">{fmtTokens(sumOf((m) => m.freshInputTokens))}</td>
                        <td className="px-3 py-2 text-right text-muted-foreground">{fmtTokens(sumOf((m) => m.cachedInputTokens))}</td>
                        <td className="px-3 py-2 text-right text-muted-foreground">{fmtTokens(sumOf((m) => m.outputTokens))}</td>
                        <td className="px-3 py-2 text-right text-muted-foreground">100%</td>
                        <td className="px-3 py-2 text-right font-bold text-foreground">{`${fmtUsd(totalCost)}${floor}`}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
                <p className="mt-1.5 text-[0.714rem] text-muted-foreground">{t('tokenStats.inputNote')}</p>
              </div>

              {Object.keys(stats.hourCounts).length > 0 && (
                <div className="border border-border rounded-lg p-3 bg-muted/20">
                  <HourHeatmap hourCounts={stats.hourCounts} />
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** A small segmented switch. Labels never wrap: a narrow row scrolls rather than stacking letters. */
function Segmented<V extends string>({
  value,
  options,
  onChange,
}: {
  value: V;
  options: { value: V; label: string }[];
  onChange: (v: V) => void;
}) {
  return (
    <div className="inline-flex flex-shrink-0 bg-muted rounded-md p-0.5" role="tablist">
      {options.map((o) => (
        <button
          key={o.value}
          role="tab"
          aria-selected={value === o.value}
          className={`px-2.5 py-0.5 text-[0.786rem] rounded whitespace-nowrap transition-colors ${
            value === o.value ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
          }`}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function Legend({ items, wrap }: { items: { label: string; color: string }[]; wrap?: boolean }) {
  return (
    <div className={`flex items-center gap-x-3 gap-y-1 text-[0.714rem] text-muted-foreground ${wrap ? 'flex-wrap' : ''}`}>
      {items.map((i) => (
        <span key={i.label} className="flex items-center gap-1 whitespace-nowrap">
          <span className="inline-block w-2.5 h-2.5 rounded-sm" style={{ backgroundColor: i.color }} />
          {i.label}
        </span>
      ))}
    </div>
  );
}

function StatCard({ label, value, sub, highlight }: { label: string; value: string; sub?: string; highlight?: boolean }) {
  return (
    <div className="bg-muted/30 rounded-lg px-3 py-2.5 min-w-0">
      <div className="text-[0.714rem] text-muted-foreground truncate">{label}</div>
      <div className={`text-sm font-semibold mt-0.5 tabular-nums ${highlight ? 'text-brand' : 'text-foreground'}`}>{value}</div>
      {sub ? <div className="text-[0.643rem] text-muted-foreground mt-0.5 truncate" title={sub}>{sub}</div> : null}
    </div>
  );
}
