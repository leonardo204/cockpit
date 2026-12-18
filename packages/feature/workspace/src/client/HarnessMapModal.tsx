'use client';

/**
 * THE HARNESS MAP (specs/harness-map.md) — participants, MCP servers, skills
 * and subagents on this PC as four columns joined by lines, opened from the top
 * bar. Select a node to see its links; its ＋ offers what it can connect to; a
 * chip's ✕ disconnects; turning off and deleting show what depends on the item
 * first. Every change goes through the same actions Settings uses.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast, useEscToClose } from '@cockpit/shared-ui';
import { publishTopic } from '@cockpit/effect-react';
import { Topics } from '@cockpit/effect-services';
import { announceParticipantsChanged } from '@cockpit/feature-agent';
import {
  candidates,
  columns,
  deletable,
  directSubagents,
  disconnectImpact,
  edges as edgesOf,
  findMcp,
  findParticipant,
  findSkill,
  findSubagent,
  handlesOf,
  impactOf,
  isOff,
  kindOf,
  linkOf,
  nabyOnly,
  neighbours,
  nodeName,
  oneLine,
  subagentsOf,
  type Dependency,
  type HarnessMap,
} from './harnessMapView';

const COL_X = [16, 320, 680] as const;
const ROW_H = 52;
const TOP = 40;
const CANVAS_W = 960;

type Dialog = { title: string; lead: string; deps: Dependency[]; go: string; soft?: boolean; onGo: () => Promise<void> };

async function naby(body: Record<string, unknown>): Promise<{ ok: boolean; error?: string; harnessMap?: HarnessMap }> {
  try {
    const res = await fetch('/api/naby', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const json = (await res.json().catch(() => null)) as { ok?: boolean; error?: string; harnessMap?: HarnessMap } | null;
    return { ok: !!json?.ok && res.ok, ...(json?.error ? { error: json.error } : {}), ...(json?.harnessMap ? { harnessMap: json.harnessMap } : {}) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

async function harness(body: Record<string, unknown>): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch('/api/harness', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const json = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
    return { ok: !!json?.ok && res.ok, ...(json?.error ? { error: json.error } : {}) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export function HarnessMapModal({ isOpen, onClose, cwd }: { isOpen: boolean; onClose: () => void; cwd?: string }) {
  const { t } = useTranslation();
  const [map, setMap] = useState<HarnessMap | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [mode, setMode] = useState<{ from: string } | null>(null);
  const [fresh, setFresh] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [busy, setBusy] = useState(false);
  const canvasRef = useRef<HTMLDivElement>(null);
  const nodeRefs = useRef(new Map<string, HTMLDivElement>());
  const [paths, setPaths] = useState<{ a: string; b: string; d: string; kind: 'set' | 'derived' }[]>([]);
  const [handlePos, setHandlePos] = useState<{ x: number; y: number } | null>(null);

  const load = useCallback(async () => {
    const r = await naby({ action: 'harnessMap.get', ...(cwd ? { cwd } : {}) });
    if (r.ok && r.harnessMap) {
      setMap(r.harnessMap);
      setLoadError(null);
    } else setLoadError(r.error ?? 'failed');
  }, [cwd]);

  useEffect(() => {
    if (!isOpen) return;
    setSelected(null);
    setMode(null);
    void load();
  }, [isOpen, load]);

  useEscToClose(() => {
    if (dialog) setDialog(null);
    else if (mode) setMode(null);
    else onClose();
  }, isOpen);

  const allEdges = useMemo(() => (map ? edgesOf(map) : []), [map]);
  const cols = useMemo(() => (map ? columns(map) : []), [map]);
  const canvasH = useMemo(() => TOP + 24 + Math.max(4, ...cols.map((c) => c.ids.length)) * ROW_H, [cols]);
  const cands = useMemo(() => (map && mode ? candidates(map, mode.from) : []), [map, mode]);

  // Lines are drawn from the nodes' measured boxes, after layout.
  const measure = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || !map) return;
    const box = canvas.getBoundingClientRect();
    const rect = (id: string) => nodeRefs.current.get(id)?.getBoundingClientRect();
    const out: typeof paths = [];
    for (const e of allEdges) {
      const A = rect(e.a);
      const B = rect(e.b);
      if (!A || !B) continue;
      const leftToRight = A.left <= B.left;
      const [L, R] = leftToRight ? [A, B] : [B, A];
      const x1 = L.right - box.left;
      const y1 = L.top + L.height / 2 - box.top;
      const x2 = R.left - box.left;
      const y2 = R.top + R.height / 2 - box.top;
      const mx = (x1 + x2) / 2;
      out.push({ a: e.a, b: e.b, kind: e.kind, d: `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}` });
    }
    setPaths(out);
    const at = mode?.from ?? selected;
    const r = at ? rect(at) : undefined;
    const h = at ? handlesOf(map, at)[0] : undefined;
    if (r && h && (mode || candidates(map, at!).length > 0)) {
      setHandlePos({ x: h.side === 'right' ? r.right - box.left + 6 : r.left - box.left - 30, y: r.top + r.height / 2 - box.top - 12 });
    } else setHandlePos(null);
  }, [allEdges, map, mode, selected]);

  useLayoutEffect(() => {
    measure();
  }, [measure, cols]);
  useEffect(() => {
    if (!isOpen) return;
    const onResize = () => measure();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [isOpen, measure]);

  const near = useMemo(() => {
    if (!selected) return null;
    return new Set([selected, ...neighbours(allEdges, selected)]);
  }, [selected, allEdges]);

  const after = useCallback(
    async (message: string, select?: string | null) => {
      await load();
      if (select !== undefined) setSelected(select);
      publishTopic(Topics.HarnessChanged, {});
      announceParticipantsChanged();
      toast(message, 'success');
    },
    [load],
  );

  const fail = (error?: string) => toast(t('harnessMap.failed', { error: error ?? '' }), 'error');

  // ---- connect / disconnect ----
  const connect = async (from: string, to: string) => {
    if (!map) return;
    const link = linkOf(map, from, to);
    if (!link) return;
    setBusy(true);
    const r = await naby({ action: 'participant.connect', id: link.participantId, kind: link.kind, name: link.name, connected: true, ...(cwd ? { cwd } : {}) });
    setBusy(false);
    setMode(null);
    if (!r.ok) return fail(r.error);
    setFresh(`${from}|${to}`);
    await after(t('harnessMap.connected', { a: nodeName(map, from), b: nodeName(map, to) }), from);
  };

  const askDisconnect = (x: string, y: string) => {
    if (!map) return;
    const link = linkOf(map, x, y);
    if (!link) return;
    const p = 'p:' + link.participantId;
    const target = kindOf(x) === 'participant' ? y : x;
    setDialog({
      title: t('harnessMap.disconnectTitle', { a: nodeName(map, p), b: nodeName(map, target) }),
      lead: t('harnessMap.disconnectLead', { a: nodeName(map, p), b: nodeName(map, target) }),
      deps: disconnectImpact(map, link.participantId, link.kind, link.name),
      go: t('harnessMap.disconnect'),
      soft: true,
      onGo: async () => {
        const r = await naby({ action: 'participant.connect', id: link.participantId, kind: link.kind, name: link.name, connected: false, ...(cwd ? { cwd } : {}) });
        if (!r.ok) return fail(r.error);
        setFresh(null);
        await after(t('harnessMap.disconnected', { a: nodeName(map, p), b: nodeName(map, target) }));
      },
    });
  };

  // ---- on / off / delete ----
  const setEnabled = async (id: string, enabled: boolean): Promise<{ ok: boolean; error?: string }> => {
    if (!map) return { ok: false };
    const k = kindOf(id);
    if (k === 'mcp') return naby({ action: 'mcp.setEnabled', name: findMcp(map, id)!.name, enabled });
    return harness({ action: 'setEnabled', id: id.slice(2), enabled });
  };

  const askToggle = (id: string) => {
    if (!map) return;
    const name = nodeName(map, id);
    if (isOff(map, id)) {
      void (async () => {
        const r = await setEnabled(id, true);
        if (!r.ok) return fail(r.error);
        await after(t('harnessMap.turnedOn', { name }));
      })();
      return;
    }
    setDialog({
      title: t('harnessMap.offTitle', { name }),
      lead: t('harnessMap.offLead'),
      deps: impactOf(map, id, 'off'),
      go: t('harnessMap.turnOff'),
      soft: true,
      onGo: async () => {
        const r = await setEnabled(id, false);
        if (!r.ok) return fail(r.error);
        await after(t('harnessMap.turnedOff', { name }));
      },
    });
  };

  const askDelete = (id: string) => {
    if (!map) return;
    const k = kindOf(id);
    const name = nodeName(map, id);
    setDialog({
      title: t('harnessMap.deleteTitle', { name }),
      lead: k === 'participant' ? t('harnessMap.deleteLeadParticipant') : t('harnessMap.deleteLead'),
      deps: impactOf(map, id, 'delete'),
      go: t('harnessMap.delete'),
      onGo: async () => {
        const r =
          k === 'participant'
            ? await naby({ action: 'participant.remove', id: id.slice(2) })
            : k === 'mcp'
              ? await naby({ action: 'mcp.remove', name: findMcp(map, id)!.name })
              : await harness({ action: 'delete', id: id.slice(2) });
        if (!r.ok) return fail(r.error);
        await after(t('harnessMap.deleted', { name }), null);
      },
    });
  };

  const onNodeClick = (id: string) => {
    if (busy) return;
    if (mode) {
      if (cands.includes(id)) void connect(mode.from, id);
      return;
    }
    setFresh(null);
    setSelected((s) => (s === id ? null : id));
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center" data-testid="harness-map">
      <div className="absolute inset-0 bg-black/50" onClick={onClose} />
      <div className="relative bg-card rounded-xl shadow-xl w-[95vw] max-w-[1560px] h-[90vh] flex flex-col overflow-hidden">
        <div className="flex items-center justify-between px-6 py-3 border-b border-border flex-shrink-0">
          <div className="min-w-0">
            <h2 className="text-sm font-medium text-foreground">{t('harnessMap.title')}</h2>
            <p className="text-[0.714rem] text-muted-foreground">{t('harnessMap.subtitle')}</p>
          </div>
          <button onClick={onClose} className="p-1 text-muted-foreground hover:text-foreground hover:bg-accent rounded" aria-label={t('common.close')}>
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
        <div className="flex items-center gap-4 px-6 py-2 text-[0.714rem] text-muted-foreground flex-wrap border-b border-border/60">
          <Swatch color="#ea580c" label={t('harnessMap.legend.org')} />
          <Swatch color="#2563eb" label={t('harnessMap.legend.user')} />
          <Swatch color="#16a34a" label={t('harnessMap.legend.project')} />
          <Swatch color="#0891b2" label={t('harnessMap.legend.tools')} />
          <span>{t('harnessMap.legend.lines')}</span>
          {map ? <span>{t('harnessMap.legend.subagents', { count: directSubagents(map).length, names: directSubagents(map).join(', ') })}</span> : null}
          <span className="ml-auto">{t('harnessMap.legend.naby')}</span>
        </div>

        <div className="flex-1 flex min-h-0">
          <div className="flex-1 overflow-auto" onClick={() => !mode && setSelected(null)}>
            {loadError ? (
              <div className="p-8 text-sm text-destructive">{t('harnessMap.loadFailed', { error: loadError })}</div>
            ) : !map ? (
              <div className="p-8 text-sm text-muted-foreground">{t('common.loading')}</div>
            ) : (
              <div ref={canvasRef} className="relative m-4" style={{ width: CANVAS_W, height: canvasH }}>
                <svg className="absolute inset-0 pointer-events-none" width={CANVAS_W} height={canvasH}>
                  {paths.map((p) => {
                    const on = !mode && selected && (p.a === selected || p.b === selected);
                    const dim = mode || (selected && !on);
                    const isFresh = fresh === `${p.a}|${p.b}` || fresh === `${p.b}|${p.a}`;
                    // A participant's direct line to a tool crosses the skills
                    // column: faint until one of its ends is selected.
                    const cross = kindOf(p.a) === 'participant' && kindOf(p.b) === 'mcp';
                    return (
                      <path
                        key={`${p.a}|${p.b}`}
                        d={p.d}
                        fill="none"
                        // A literal colour: an SVG presentation attribute does not
                        // resolve var(), and the highlighted line simply vanished.
                        stroke={isFresh ? '#16a34a' : on ? '#7c6cf0' : '#9ca3af'}
                        strokeWidth={isFresh || on ? 2.2 : 1.4}
                        strokeDasharray={p.kind === 'derived' ? '4 4' : undefined}
                        opacity={dim && !isFresh ? 0.1 : cross && !on && !isFresh ? 0.25 : 1}
                      />
                    );
                  })}
                </svg>
                {cols.map((c, ci) => (
                  <div key={c.key}>
                    <div className="absolute text-xs font-bold text-muted-foreground" style={{ left: COL_X[ci], top: 4 }}>
                      {t(`harnessMap.col.${c.key}`)}
                    </div>
                    {c.ids.map((id, i) => (
                      <MapNode
                        key={id}
                        id={id}
                        map={map}
                        allEdges={allEdges}
                        x={COL_X[ci]!}
                        y={TOP + i * ROW_H}
                        refFn={(el) => {
                          if (el) nodeRefs.current.set(id, el);
                          else nodeRefs.current.delete(id);
                        }}
                        state={
                          mode
                            ? cands.includes(id)
                              ? 'candidate'
                              : id === mode.from
                                ? 'selected'
                                : 'dim'
                            : selected
                              ? id === selected
                                ? 'selected'
                                : near?.has(id)
                                  ? 'normal'
                                  : 'dim'
                              : 'normal'
                        }
                        onClick={() => onNodeClick(id)}
                      />
                    ))}
                  </div>
                ))}
                {handlePos ? (
                  <button
                    type="button"
                    data-testid="harness-map-plus"
                    className={`absolute z-20 w-6 h-6 rounded-full border-2 border-card text-white text-sm leading-none shadow ${mode ? 'bg-emerald-600' : 'bg-brand'} hover:scale-110 transition-transform`}
                    style={{ left: handlePos.x, top: handlePos.y }}
                    title={mode ? t('harnessMap.cancelConnect') : t('harnessMap.connectHint')}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (mode) setMode(null);
                      else if (selected) setMode({ from: selected });
                    }}
                  >
                    {mode ? '×' : '＋'}
                  </button>
                ) : null}
              </div>
            )}
          </div>

          <aside className="w-80 flex-shrink-0 border-l border-border p-4 overflow-y-auto text-xs" data-testid="harness-map-panel">
            {mode && map ? (
              <div className="rounded-lg bg-emerald-50 dark:bg-emerald-950/40 p-3 mb-3 text-emerald-800 dark:text-emerald-200">
                {t('harnessMap.pickTarget', { name: nodeName(map, mode.from), what: t(kindOf(mode.from) === 'participant' ? 'harnessMap.mcpOrSkill' : 'harnessMap.participant') })}
                <button className="ml-2 underline" onClick={() => setMode(null)}>
                  {t('common.cancel')}
                </button>
              </div>
            ) : null}
            {map && selected && findAny(map, selected) ? (
              <Panel
                key={selected}
                id={selected}
                map={map}
                allEdges={allEdges}
                busy={busy}
                onDisconnect={askDisconnect}
                onToggle={askToggle}
                onDelete={askDelete}
              />
            ) : (
              <div className="text-muted-foreground space-y-2">
                <p className="font-semibold text-foreground">{t('harnessMap.emptyTitle')}</p>
                <p>{t('harnessMap.emptyBody')}</p>
              </div>
            )}
          </aside>
        </div>
      </div>

      {dialog ? <ReviewDialog dialog={dialog} onClose={() => setDialog(null)} /> : null}
    </div>
  );
}

function findAny(map: HarnessMap, id: string) {
  return findParticipant(map, id) ?? findMcp(map, id) ?? findSkill(map, id) ?? findSubagent(map, id);
}

function Swatch({ color, label }: { color: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1">
      <i className="inline-block w-2.5 h-2.5 rounded-sm" style={{ backgroundColor: color }} />
      {label}
    </span>
  );
}

function Badge({ tone, children }: { tone: 'on' | 'off' | 'only' | 'org' | 'pin' | 'warn' | 'plain'; children: React.ReactNode }) {
  const cls = {
    on: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300',
    off: 'bg-muted text-muted-foreground',
    only: 'bg-violet-50 text-violet-700 dark:bg-violet-950/50 dark:text-violet-300',
    org: 'bg-orange-50 text-orange-700 dark:bg-orange-950/50 dark:text-orange-300',
    pin: 'bg-cyan-50 text-cyan-700 dark:bg-cyan-950/50 dark:text-cyan-300',
    warn: 'bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300',
    plain: 'bg-muted text-muted-foreground',
  }[tone];
  return <span className={`ml-1.5 inline-block rounded-full px-1.5 py-px text-[0.643rem] font-sans align-[1px] ${cls}`}>{children}</span>;
}

function MapNode({
  id,
  map,
  allEdges,
  x,
  y,
  state,
  refFn,
  onClick,
}: {
  id: string;
  map: HarnessMap;
  allEdges: ReturnType<typeof edgesOf>;
  x: number;
  y: number;
  state: 'normal' | 'selected' | 'dim' | 'candidate';
  refFn: (el: HTMLDivElement | null) => void;
  onClick: () => void;
}) {
  const { t } = useTranslation();
  const k = kindOf(id);
  const off = isOff(map, id);
  const p = findParticipant(map, id);
  const m = findMcp(map, id);
  const s = findSkill(map, id) ?? findSubagent(map, id);
  const edge =
    k === 'participant'
      ? 'border-violet-300 dark:border-violet-700'
      : k === 'mcp'
        ? 'border-l-4 border-l-cyan-600'
        : k === 'skill'
          ? `border-l-4 ${s?.scope === 'org' ? 'border-l-orange-600' : s?.scope === 'project' ? 'border-l-green-600' : 'border-l-blue-600'}`
          : 'border-dashed';
  const ring =
    state === 'selected'
      ? 'ring-2 ring-brand/40'
      : state === 'candidate'
        ? 'ring-2 ring-emerald-500/60 border-emerald-500'
        : '';
  return (
    <div
      ref={refFn}
      data-node={id}
      data-state={state}
      className={`absolute z-10 cursor-pointer rounded-lg border-[1.5px] border-border bg-card px-2.5 py-1.5 text-[0.82rem] whitespace-nowrap max-w-[270px] overflow-hidden text-ellipsis transition-opacity ${edge} ${ring} ${state === 'dim' ? 'opacity-20' : ''} ${off ? 'text-muted-foreground' : 'text-foreground'}`}
      style={{ left: x, top: y }}
      title={s?.description ?? undefined}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
    >
      {p ? (
        <>
          <span>{p.displayName}</span>
          {p.pinned ? <Badge tone="pin">{t('harnessMap.badge.autoJoin')}</Badge> : null}
          {p.runner ? <Badge tone="plain">{p.runner}</Badge> : null}
          {!p.mcpServers.length && !p.skills.length ? <Badge tone="warn">{t('harnessMap.badge.noLinks')}</Badge> : null}
          <small className="block text-[0.7rem] text-muted-foreground font-mono">{p.name}</small>
        </>
      ) : (
        <>
          <span className="font-mono">{m?.name ?? s?.name}</span>
          {m?.proposed ? (
            <Badge tone="warn">{t('harnessMap.badge.proposed')}</Badge>
          ) : off ? (
            <Badge tone="off">{t('harnessMap.badge.off')}</Badge>
          ) : (
            <Badge tone="on">{t('harnessMap.badge.on')}</Badge>
          )}
          {s?.scope === 'org' ? <Badge tone="org">{t('harnessMap.badge.org')}</Badge> : null}
          {s?.scope === 'project' ? <Badge tone="plain">{t('harnessMap.badge.project')}</Badge> : null}
          {k === 'skill' && subagentsOf(map, id).length ? <Badge tone="plain">{t('harnessMap.badge.subagents', { count: subagentsOf(map, id).length })}</Badge> : null}
          {k !== 'skill' && !off && nabyOnly(allEdges, id) ? <Badge tone="only">{t('harnessMap.badge.nabyOnly')}</Badge> : null}
          {m ? (
            <small className="block text-[0.7rem] text-muted-foreground">
              {m.via === 'exec' ? t('harnessMap.via.exec') : t('harnessMap.via.mcp', { where: t(`harnessMap.where.${m.where}`) })}
            </small>
          ) : null}
        </>
      )}
      {state === 'candidate' ? (
        <span className="absolute -top-2 right-1 rounded bg-emerald-600 px-1 text-[0.6rem] text-white">{t('harnessMap.clickToConnect')}</span>
      ) : null}
    </div>
  );
}

function Chip({ label, tone, onRemove }: { label: string; tone: 'mcp' | 'skill' | 'who' | 'plain'; onRemove?: () => void }) {
  const cls = {
    mcp: 'bg-cyan-50 text-cyan-800 dark:bg-cyan-950/50 dark:text-cyan-200 font-mono',
    skill: 'bg-blue-50 text-blue-800 dark:bg-blue-950/50 dark:text-blue-200 font-mono',
    who: 'bg-violet-50 text-violet-800 dark:bg-violet-950/50 dark:text-violet-200',
    plain: 'bg-muted text-foreground font-mono',
  }[tone];
  return (
    <span className={`inline-flex items-center gap-1 rounded-full pl-2.5 ${onRemove ? 'pr-1' : 'pr-2.5'} py-0.5 mr-1.5 mb-1.5 ${cls}`}>
      {label}
      {onRemove ? (
        <button type="button" className="rounded-full px-1 hover:bg-black/10" onClick={onRemove} aria-label="disconnect" data-testid="harness-map-disconnect">
          ✕
        </button>
      ) : null}
    </span>
  );
}

function Panel({
  id,
  map,
  allEdges,
  busy,
  onDisconnect,
  onToggle,
  onDelete,
}: {
  id: string;
  map: HarnessMap;
  allEdges: ReturnType<typeof edgesOf>;
  busy: boolean;
  onDisconnect: (x: string, y: string) => void;
  onToggle: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  const { t } = useTranslation();
  const k = kindOf(id);
  const off = isOff(map, id);
  const linked = (pred: (other: string) => boolean) => neighbours(allEdges, id).filter(pred);
  const none = <span className="text-muted-foreground">{t('harnessMap.none')}</span>;
  const sec = (title: string) => <div className="mt-3 mb-1.5 text-[0.7rem] text-muted-foreground">{title}</div>;
  const btn = 'text-xs border border-border rounded-md px-2.5 py-1 hover:bg-accent disabled:opacity-40 disabled:cursor-not-allowed';
  const danger = 'text-xs border border-destructive/30 text-destructive rounded-md px-2.5 py-1 hover:bg-destructive/10 disabled:opacity-40 disabled:cursor-not-allowed';
  const s = findSkill(map, id) ?? findSubagent(map, id);
  const m = findMcp(map, id);
  const kindText =
    k === 'participant'
      ? t('harnessMap.kind.participant')
      : k === 'mcp'
        ? `${t('harnessMap.kind.mcp')} · ${m!.via === 'exec' ? t('harnessMap.via.exec') : t('harnessMap.via.mcp', { where: t(`harnessMap.where.${m!.where}`) })}`
        : `${t(`harnessMap.kind.${k}`)} · ${t(`harnessMap.scope.${s!.scope}`)}`;
  const org = s?.scope === 'org';
  const canDelete = deletable(map, id);
  // The one line: the author's own description, or — for a built-in tool — the
  // sentence Settings already shows for it. Nothing written is "no description".
  const fullText =
    findParticipant(map, id)?.description ??
    s?.description ??
    (m ? (m.via === 'exec' ? t('harnessMap.asideDescription') : m.preset ? t(`systemMcp.presets.${m.name}.description`, { defaultValue: '' }) : '') : '');
  const [expanded, setExpanded] = useState(false);
  const short = oneLine(fullText);

  return (
    <div>
      <div className={`text-sm font-semibold text-foreground ${k === 'participant' ? '' : 'font-mono'}`}>{nodeName(map, id)}</div>
      <div className="text-[0.7rem] text-muted-foreground">{kindText}</div>
      <div className={`mt-2 rounded-md px-2.5 py-1.5 leading-relaxed ${fullText ? 'bg-accent/50 text-foreground' : 'bg-muted/50 text-muted-foreground'}`} data-testid="harness-map-description">
        {fullText ? (expanded ? fullText : short) : t('harnessMap.noDescription')}
        {fullText && short !== fullText ? (
          <button type="button" className="ml-1.5 text-brand hover:underline" onClick={() => setExpanded((v) => !v)}>
            {expanded ? t('harnessMap.less') : t('harnessMap.more')}
          </button>
        ) : null}
      </div>

      {k === 'participant' ? (
        <>
          {sec(t('harnessMap.sec.mcp'))}
          {linked((o) => kindOf(o) === 'mcp').map((o) => <Chip key={o} label={nodeName(map, o)} tone="mcp" onRemove={() => onDisconnect(id, o)} />)}
          {linked((o) => kindOf(o) === 'mcp').length ? null : none}
          {sec(t('harnessMap.sec.skills'))}
          {linked((o) => kindOf(o) === 'skill').map((o) => <Chip key={o} label={nodeName(map, o)} tone="skill" onRemove={() => onDisconnect(id, o)} />)}
          {linked((o) => kindOf(o) === 'skill').length ? null : none}
          <p className="mt-3 text-muted-foreground">{t('harnessMap.plusHint')}</p>
          <div className="mt-3 flex gap-1.5 flex-wrap">
            <button className={danger} disabled={busy} onClick={() => onDelete(id)} data-testid="harness-map-delete">
              {t('harnessMap.delete')}
            </button>
          </div>
        </>
      ) : null}

      {k === 'mcp' || k === 'skill' ? (
        <>
          {sec(t('harnessMap.sec.participants'))}
          {linked((o) => kindOf(o) === 'participant').map((o) => <Chip key={o} label={nodeName(map, o)} tone="who" onRemove={() => onDisconnect(o, id)} />)}
          {linked((o) => kindOf(o) === 'participant').length ? null : none}
          {sec(k === 'mcp' ? t('harnessMap.sec.usedBySkills') : t('harnessMap.sec.skillUses'))}
          {linked((o) => (k === 'mcp' ? kindOf(o) === 'skill' : kindOf(o) === 'mcp')).map((o) => <Chip key={o} label={nodeName(map, o)} tone="plain" />)}
          {linked((o) => (k === 'mcp' ? kindOf(o) === 'skill' : kindOf(o) === 'mcp')).length ? null : none}
          {k === 'skill' ? (
            <>
              {sec(t('harnessMap.sec.subagents'))}
              {subagentsOf(map, id).map((n) => <Chip key={n} label={n} tone="plain" />)}
              {subagentsOf(map, id).length ? null : none}
            </>
          ) : null}
          <p className="mt-1 text-[0.7rem] text-muted-foreground">{t('harnessMap.derivedNote')}</p>
        </>
      ) : null}

      {k === 'subagent' ? (
        <>
          {sec(t('harnessMap.sec.calledBy'))}
          {linked(() => true).map((o) => <Chip key={o} label={nodeName(map, o)} tone="plain" />)}
          {linked(() => true).length ? null : none}
          <p className="mt-1 text-[0.7rem] text-muted-foreground">{t('harnessMap.derivedNote')}</p>
        </>
      ) : null}

      {k !== 'participant' ? (
        <div className="mt-4 flex gap-1.5 flex-wrap">
          {m?.proposed ? (
            <p className="text-muted-foreground">{t('harnessMap.proposedNote')}</p>
          ) : (
            <button className={btn} disabled={busy} onClick={() => onToggle(id)} data-testid="harness-map-toggle">
              {off ? t('harnessMap.turnOn') : t('harnessMap.turnOff')}
            </button>
          )}
          <button className={danger} disabled={busy || !canDelete} onClick={() => onDelete(id)} data-testid="harness-map-delete">
            {t('harnessMap.delete')}
          </button>
        </div>
      ) : null}
      {org ? <p className="mt-2 text-muted-foreground">{t('harnessMap.orgNote')}</p> : null}
      {m?.via === 'exec' ? <p className="mt-2 text-muted-foreground">{t('harnessMap.execNote')}</p> : null}
    </div>
  );
}

function ReviewDialog({ dialog, onClose }: { dialog: Dialog; onClose: () => void }) {
  const { t } = useTranslation();
  const [running, setRunning] = useState(false);
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center" data-testid="harness-map-review">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="relative w-[480px] max-w-[92vw] rounded-xl bg-card p-5 shadow-xl text-sm">
        <h4 className="text-[0.95rem] font-semibold text-foreground">{dialog.title}</h4>
        <p className="mt-1 mb-3 text-muted-foreground text-[0.82rem]">{dialog.lead}</p>
        {dialog.deps.length ? (
          dialog.deps.map((d) => (
            <div key={d.key} className={`rounded-lg border p-2.5 mb-2 text-[0.8rem] ${d.warn ? 'border-amber-300 bg-amber-50/60 dark:bg-amber-950/30' : 'border-border'}`}>
              <div className="font-semibold text-foreground">
                {d.warn ? '⚠ ' : ''}
                {t(`harnessMap.dep.${d.key}`, { count: d.count ?? d.items.length })}
              </div>
              {d.items.length ? (
                <ul className="mt-1 ml-4 list-disc text-muted-foreground">
                  {d.items.map((i) => (
                    <li key={i} className="font-mono">
                      {i}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ))
        ) : (
          <div className="rounded-lg border border-border p-2.5 text-muted-foreground">{t('harnessMap.dep.none')}</div>
        )}
        <div className="mt-4 flex justify-end gap-2">
          <button className="rounded-md border border-border px-3 py-1.5 text-sm hover:bg-accent" onClick={onClose} autoFocus>
            {t('common.cancel')}
          </button>
          <button
            className={`rounded-md px-3 py-1.5 text-sm text-white disabled:opacity-50 ${dialog.soft ? 'bg-amber-600 hover:bg-amber-700' : 'bg-destructive hover:bg-destructive/90'}`}
            disabled={running}
            data-testid="harness-map-confirm"
            onClick={async () => {
              setRunning(true);
              try {
                await dialog.onGo();
              } finally {
                setRunning(false);
                onClose();
              }
            }}
          >
            {dialog.go}
          </button>
        </div>
      </div>
    </div>
  );
}
