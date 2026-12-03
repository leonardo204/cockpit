'use client';

/**
 * THE PARTICIPANT EDITOR (multi-agent-chat R1.1, R5.2, §8.5, MAC-M3).
 *
 * Seven sections, in the order R1.1 groups a participant: identity, instructions,
 * knowledge, guardrails, external resources (MCP), skills, model and memory. The
 * description carries the one sentence that matters most — naby reads it to
 * decide when to hand work over — so the hint under it says exactly that.
 *
 * Saved through `participant.put` (never `agent.put`, which would turn the row
 * into a custom agent and drop its profile). The form logic — fill, validate,
 * request body — is participantForm.ts; this file only draws it.
 *
 * Where the choices come from: MCP servers from the runtime state (`GET
 * /api/naby` → `mcp`), skills from the harness (`/api/harness`, kind 'skill'),
 * models from the stored-model list feature-agent shares with the agent editor
 * (no `auto` — that value is the chat bar's only), and the tools a participant
 * can be granted from `tools.list` (MAC-M4 — built by the turn's own builders).
 *
 * WHAT IT MAY DO (§8.14, MAC-M7) is chosen as a permission level — five cards
 * plus an "ask me every time" switch (`ParticipantPermissionField`). The old
 * chips (pick a suggestion or type a name; an MCP tool is `server__tool`) are the
 * folded advanced option, the `custom` level; touching them selects it.
 *
 * OPENED ON A RECOMMENDATION (§8.13, MAC-M6). With `recommendation`, the form is
 * naby's draft of a NEW participant (`formFromDraft`) and a banner on top says
 * why naby suggested it — "naby's suggestion · <reason>" — with the three ways
 * out: "Save and add to conversation" (`participant.put` →
 * `session.participants.add` → `session.recommendations.accept`), "Save only"
 * (`put` → `accept`) and "Discard" (`session.recommendations.dismiss`). Nothing
 * from the draft reaches a turn until it is saved here.
 */

import { memo, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { NabyAvatar, toast } from '@cockpit/shared-ui';
import {
  CLAUDE_MODELS_FOR_AGENTS,
  ParticipantAvatar,
  announceParticipantsChanged,
  type RecommendationInfo,
} from '@cockpit/feature-agent';
import {
  AVATAR_PRESETS,
  COLOR_PRESETS,
  PARTICIPANT_LIMITS,
  newKnowledgeId,
  participantPutBody,
  validateParticipantForm,
  withToolRefs,
  type FormError,
  type MemoryScope,
  type ParticipantForm,
} from './participantForm';
import { runRecommendationChoice, type RecommendationChoice } from './recommendationChoice';
import { ParticipantPermissionField } from './ParticipantPermissionField';
import type { ParticipantPermissionValue, PermissionLevelChoice } from '@cockpit/feature-agent';

/** Field chrome without a width, so a sized field never fights `w-full`. */
const FIELD = 'text-xs px-2 py-1.5 rounded-md border border-border bg-background text-foreground';
const INPUT = `w-full ${FIELD}`;
const LABEL = 'text-[0.714rem] font-semibold text-muted-foreground';
const SMALL_BTN =
  'shrink-0 whitespace-nowrap text-xs px-2 py-1 rounded-md border border-border text-foreground hover:bg-accent disabled:opacity-50';

type EditorReply = { ok: boolean; error?: string; participants?: unknown; participant?: { id?: unknown } };

async function nabyPost(body: Record<string, unknown>): Promise<EditorReply> {
  try {
    const res = await fetch('/api/naby', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = (await res.json().catch(() => null)) as Omit<EditorReply, 'ok'> & { ok?: boolean } | null;
    if (!json) return { ok: false, error: `request failed (${res.status})` };
    return {
      ok: !!json.ok && res.ok,
      ...(json.error ? { error: json.error } : {}),
      participants: json.participants,
      ...(json.participant ? { participant: json.participant } : {}),
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** The MCP server names the runtime knows (approved ones only). */
async function readMcpNames(): Promise<string[]> {
  try {
    const res = await fetch('/api/naby');
    if (!res.ok) return [];
    const json = (await res.json()) as { mcp?: { name?: unknown; status?: unknown }[] };
    return (json.mcp ?? [])
      .filter((m) => typeof m.name === 'string' && m.status !== 'proposed')
      .map((m) => m.name as string);
  } catch {
    return [];
  }
}

type ToolLevels = Record<PermissionLevelChoice, string[]>;

/** The tools a participant can be granted on this machine (`tools.list`), and
 *  the ones each permission level includes (§8.14 — resolved by the server). */
async function readToolCatalog(): Promise<{ names: string[]; levels: ToolLevels }> {
  const empty: ToolLevels = { none: [], read: [], write: [], elevated: [], all: [] };
  try {
    const res = await fetch('/api/naby', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'tools.list' }),
    });
    if (!res.ok) return { names: [], levels: empty };
    const json = (await res.json()) as { ok?: boolean; tools?: unknown; levels?: unknown };
    const names = Array.isArray(json.tools) ? json.tools.filter((n): n is string => typeof n === 'string') : [];
    const raw = json.levels && typeof json.levels === 'object' ? (json.levels as Record<string, unknown>) : {};
    const levels = { ...empty };
    for (const k of Object.keys(empty) as PermissionLevelChoice[]) {
      const v = raw[k];
      if (Array.isArray(v)) levels[k] = v.filter((n): n is string => typeof n === 'string');
    }
    return { names, levels };
  } catch {
    return { names: [], levels: empty };
  }
}

/** Enabled harness skills across the scopes this user can see. */
async function readSkillNames(cwd?: string): Promise<{ name: string; description?: string }[]> {
  const scopes: { scope: string; scopeKey?: string }[] = [{ scope: 'user' }, { scope: 'org' }];
  if (cwd) scopes.push({ scope: 'project', scopeKey: cwd });
  const seen = new Map<string, { name: string; description?: string }>();
  await Promise.all(
    scopes.map(async ({ scope, scopeKey }) => {
      try {
        const params = new URLSearchParams({ scope });
        if (scopeKey) params.set('scopeKey', scopeKey);
        const res = await fetch(`/api/harness?${params.toString()}`);
        if (!res.ok) return;
        const json = (await res.json()) as { items?: { kind?: unknown; name?: unknown; status?: unknown; description?: unknown }[] };
        for (const it of json.items ?? []) {
          if (it.kind !== 'skill' || it.status !== 'enabled' || typeof it.name !== 'string') continue;
          if (!seen.has(it.name)) {
            seen.set(it.name, {
              name: it.name,
              ...(typeof it.description === 'string' ? { description: it.description } : {}),
            });
          }
        }
      } catch {
        /* a scope that cannot be read offers nothing */
      }
    }),
  );
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** One numbered section, per the prototype's editor. */
function Section({ n, title, sub, children, id }: { n: number; title: string; sub?: string; children: ReactNode; id: string }) {
  return (
    <section className="border-t border-border pt-3.5 first:border-t-0 first:pt-0" data-editor-section={id}>
      <div className="mb-2.5 flex items-center gap-2 text-[0.929rem] font-extrabold text-foreground">
        <span className="grid h-5 w-5 place-items-center rounded-md bg-accent text-[0.714rem] text-brand">{n}</span>
        {title}
        {sub ? <span className="text-[0.714rem] font-semibold text-muted-foreground">{sub}</span> : null}
      </div>
      <div className="space-y-2.5">{children}</div>
    </section>
  );
}

function FieldError({ errors, field }: { errors: FormError[]; field: string }) {
  const { t } = useTranslation();
  const mine = errors.filter((e) => e.field === field);
  if (mine.length === 0) return null;
  return (
    <>
      {mine.map((e, i) => (
        <p key={i} className="text-[0.714rem] font-semibold text-destructive" data-testid={`editor-error-${e.code}`}>
          {t(`participants.editor.err.${e.code}`, { defaultValue: e.code, ...(e.params ?? {}) })}
        </p>
      ))}
    </>
  );
}

/** A checklist of names (MCP servers, skills). */
function CheckList({
  options,
  selected,
  onToggle,
  empty,
}: {
  options: { name: string; hint?: string }[];
  selected: readonly string[];
  onToggle: (name: string) => void;
  empty: string;
}) {
  // Selected names the catalogue no longer lists stay visible (and removable).
  const all: { name: string; hint?: string }[] = [
    ...options,
    ...selected.filter((s) => !options.some((o) => o.name === s)).map((name) => ({ name })),
  ];
  if (all.length === 0) return <p className="text-xs text-muted-foreground">{empty}</p>;
  return (
    <div className="flex flex-wrap gap-1.5">
      {all.map((o) => {
        const on = selected.includes(o.name);
        return (
          <button
            key={o.name}
            type="button"
            onClick={() => onToggle(o.name)}
            aria-pressed={on}
            title={o.hint}
            className={`flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs font-semibold ${
              on ? 'border-brand/50 bg-accent text-brand' : 'border-border text-foreground hover:bg-muted'
            }`}
          >
            <span
              className={`grid h-3.5 w-3.5 place-items-center rounded-sm border text-[0.643rem] ${
                on ? 'border-brand bg-brand text-primary-foreground' : 'border-border'
              }`}
              aria-hidden="true"
            >
              {on ? '✓' : ''}
            </span>
            {o.name}
          </button>
        );
      })}
    </div>
  );
}

export type { RecommendationChoice };

/** The banner above a form opened on naby's recommendation. Pure props. */
export const RecommendationBanner = memo(function RecommendationBanner({
  recommendation,
  busy,
  onChoose,
}: {
  recommendation: Pick<RecommendationInfo, 'reason' | 'specialty'>;
  busy: boolean;
  onChoose: (choice: RecommendationChoice) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="rounded-lg border-[1.5px] border-dashed border-brand/60 bg-accent/60 p-3" data-testid="recommendation-banner">
      <div className="flex items-start gap-2">
        <NabyAvatar size={22} />
        <div className="min-w-0 flex-1">
          <p className="text-xs font-bold text-foreground" data-testid="recommendation-banner-reason">
            {t('participants.recommend.why', {
              defaultValue: "naby's suggestion · {{reason}}",
              reason: recommendation.reason,
            })}
          </p>
          <p className="mt-0.5 text-[0.714rem] font-semibold text-brand">{recommendation.specialty}</p>
          <p className="mt-0.5 text-[0.714rem] text-muted-foreground">
            {t('participants.recommend.editorHint', {
              defaultValue: 'Check the draft, then save it. Nothing from it reaches a conversation until it is saved.',
            })}
          </p>
        </div>
      </div>
      <div className="mt-2.5 flex flex-wrap justify-end gap-1.5">
        <button
          type="button"
          onClick={() => onChoose('discard')}
          disabled={busy}
          className="text-xs px-3 py-1.5 rounded-md border border-border text-muted-foreground hover:text-foreground disabled:opacity-50"
          data-testid="recommendation-discard"
        >
          {t('participants.recommend.discard', { defaultValue: 'Discard' })}
        </button>
        <button
          type="button"
          onClick={() => onChoose('save-only')}
          disabled={busy}
          className="text-xs px-3 py-1.5 rounded-md border border-border text-foreground hover:bg-accent disabled:opacity-50"
          data-testid="recommendation-save-only"
        >
          {t('participants.recommend.saveOnly', { defaultValue: 'Save only' })}
        </button>
        <button
          type="button"
          onClick={() => onChoose('save-add')}
          disabled={busy}
          className="text-xs px-3 py-1.5 rounded-md border border-transparent bg-primary font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
          data-testid="recommendation-save-add"
        >
          {t('participants.recommend.saveAdd', { defaultValue: 'Save and add to conversation' })}
        </button>
      </div>
    </div>
  );
});

type AgyInfo = { state: string; models: { id: string; name: string }[] };

/** The agy connection as the settings card sees it (agy-subagent §4.1). */
async function readAgyInfo(): Promise<AgyInfo> {
  try {
    const res = await fetch('/api/naby', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'agy.get' }),
    });
    const json = (await res.json().catch(() => null)) as
      | { agy?: { status?: { state?: string; models?: { id: string; name: string }[] } } }
      | null;
    return {
      state: json?.agy?.status?.state ?? 'error',
      models: json?.agy?.status?.models ?? [],
    };
  } catch {
    return { state: 'error', models: [] };
  }
}

export const ParticipantEditor = memo(function ParticipantEditor({
  initial,
  cwd,
  onCancel,
  onSaved,
  recommendation,
}: {
  initial: ParticipantForm;
  cwd?: string;
  onCancel: () => void;
  /** Called with the server's participant list after a save. */
  onSaved: (participants: unknown) => void;
  /** Opened on naby's recommendation of a new participant (§8.13). */
  recommendation?: RecommendationInfo;
}) {
  const { t } = useTranslation();
  const [form, setForm] = useState<ParticipantForm>(initial);
  const [busy, setBusy] = useState(false);
  const [triedSave, setTriedSave] = useState(false);
  const [toolDraft, setToolDraft] = useState('');
  const [mcpNames, setMcpNames] = useState<string[]>([]);
  const [skills, setSkills] = useState<{ name: string; description?: string }[]>([]);
  const [toolNames, setToolNames] = useState<string[]>([]);
  const [toolLevels, setToolLevels] = useState<ToolLevels | undefined>(undefined);
  // agy-subagent §4.3: the runner's state and models, read when agy is chosen.
  const [agyInfo, setAgyInfo] = useState<AgyInfo | undefined>(undefined);
  useEffect(() => {
    if (form.runner !== 'agy' || agyInfo) return;
    let alive = true;
    void readAgyInfo().then((i) => alive && setAgyInfo(i));
    return () => {
      alive = false;
    };
  }, [form.runner, agyInfo]);

  useEffect(() => {
    let alive = true;
    void readMcpNames().then((n) => alive && setMcpNames(n));
    void readSkillNames(cwd).then((s) => alive && setSkills(s));
    void readToolCatalog().then((c) => {
      if (!alive) return;
      setToolNames(c.names);
      setToolLevels(c.levels);
    });
    return () => {
      alive = false;
    };
  }, [cwd]);

  const errors = useMemo(() => validateParticipantForm(form), [form]);
  const shown = triedSave ? errors : [];
  const set = useCallback(<K extends keyof ParticipantForm>(k: K, v: ParticipantForm[K]) => {
    setForm((f) => ({ ...f, [k]: v }));
  }, []);
  const toggleIn = (k: 'mcpServers' | 'skills', name: string) =>
    setForm((f) => ({
      ...f,
      [k]: f[k].includes(name) ? f[k].filter((x) => x !== name) : [...f[k], name],
    }));

  const save = useCallback(async () => {
    setTriedSave(true);
    if (validateParticipantForm(form).length > 0) return;
    setBusy(true);
    const res = await nabyPost(participantPutBody(form));
    setBusy(false);
    if (!res.ok) {
      toast(
        t('participants.settings.actionFailed', { defaultValue: 'Could not do that: {{error}}', error: res.error ?? '' }),
        'error',
      );
      return;
    }
    toast(t('participants.settings.saved', { defaultValue: 'Participant saved.' }), 'success');
    announceParticipantsChanged();
    onSaved(res.participants);
  }, [form, onSaved, t]);

  // The recommendation banner's three ways out (§8.13 R9.3) — the request
  // sequences live in recommendationChoice.ts; this only validates and reports.
  const choose = useCallback(
    async (choice: RecommendationChoice) => {
      if (!recommendation) return;
      if (choice !== 'discard') {
        setTriedSave(true);
        if (validateParticipantForm(form).length > 0) return;
      }
      setBusy(true);
      const out = await runRecommendationChoice(
        choice,
        recommendation,
        choice === 'discard' ? null : participantPutBody(form),
        nabyPost,
      );
      setBusy(false);
      if (!out.ok) {
        toast(
          t('participants.settings.actionFailed', { defaultValue: 'Could not do that: {{error}}', error: out.error }),
          'error',
        );
        return;
      }
      announceParticipantsChanged();
      if (choice === 'discard') {
        toast(t('participants.recommend.discarded', { defaultValue: 'Suggestion discarded.' }), 'success');
        onCancel();
        return;
      }
      if (out.acceptError) {
        toast(
          t('participants.recommend.savedNotClosed', {
            defaultValue: 'Saved, but the suggestion could not be closed: {{error}}',
            error: out.acceptError,
          }),
          'error',
        );
      }
      if (out.addError) {
        toast(
          t('participants.recommend.savedNotAdded', {
            defaultValue: 'Saved, but could not add it to the conversation: {{error}}',
            error: out.addError,
          }),
          'error',
        );
      } else if (!out.acceptError) {
        toast(
          choice === 'save-add'
            ? t('participants.recommend.savedAdded', { defaultValue: 'Saved and added to the conversation.' })
            : t('participants.settings.saved', { defaultValue: 'Participant saved.' }),
          'success',
        );
      }
      onSaved(out.participants);
    },
    [recommendation, form, onCancel, onSaved, t],
  );

  // Touching the chip list means "pick tools yourself" — the `custom` level.
  const setToolRefs = (next: string[]) => setForm((f) => withToolRefs(f, next));
  const addTool = () => {
    const name = toolDraft.trim();
    if (!name) return;
    if (!form.toolRefs.includes(name)) setToolRefs([...form.toolRefs, name]);
    setToolDraft('');
  };
  const setPermission = useCallback(
    (permission: ParticipantPermissionValue) => setForm((f) => ({ ...f, permission })),
    [],
  );

  const modelOptions = CLAUDE_MODELS_FOR_AGENTS.filter((o) => o.value !== '');
  const modelKnown = form.model === '' || modelOptions.some((o) => o.value === form.model);

  return (
    <div className="space-y-4 rounded-xl border border-brand/40 bg-card p-4 shadow-card" data-testid="participant-editor">
      <div>
        <h3 className="text-[1rem] font-extrabold text-foreground">
          {form.id
            ? t('participants.editor.titleEdit', { defaultValue: 'Edit participant' })
            : t('participants.editor.titleNew', { defaultValue: 'New participant' })}
        </h3>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {t('participants.editor.intro', {
            defaultValue: 'The spec naby uses when it hands this participant work. Participants speak only to naby.',
          })}
        </p>
      </div>

      {recommendation ? (
        <RecommendationBanner recommendation={recommendation} busy={busy} onChoose={(c) => void choose(c)} />
      ) : null}

      {/* 1 — identity */}
      <Section n={1} id="identity" title={t('participants.editor.sec.identity', { defaultValue: 'Identity' })}>
        <div className="grid grid-cols-[auto_1fr_1fr] items-start gap-3">
          <div className="space-y-1">
            <span className={LABEL}>{t('participants.editor.avatar', { defaultValue: 'Avatar' })}</span>
            <div className="flex items-center gap-1.5">
              <ParticipantAvatar
                avatar={form.avatarImage ? { kind: 'image', dataUrl: form.avatarImage } : { kind: 'emoji', value: form.avatarEmoji || '?' }}
                color={/^#/.test(form.color) ? form.color : '#8B8FA3'}
                size="lg"
              />
              <input
                value={form.avatarImage ? '' : form.avatarEmoji}
                onChange={(e) => setForm((f) => ({ ...f, avatarEmoji: e.target.value.slice(0, 8), avatarImage: undefined }))}
                placeholder={form.avatarImage ? t('participants.editor.avatarImage', { defaultValue: 'image' }) : '🙂'}
                className={`${FIELD} w-14 text-center text-base`}
                aria-label={t('participants.editor.avatar', { defaultValue: 'Avatar' })}
              />
            </div>
            <div className="flex max-w-[11rem] flex-wrap gap-1">
              {AVATAR_PRESETS.map((e) => (
                <button
                  key={e}
                  type="button"
                  onClick={() => setForm((f) => ({ ...f, avatarEmoji: e, avatarImage: undefined }))}
                  className={`grid h-7 w-7 place-items-center rounded-md border text-sm ${
                    !form.avatarImage && form.avatarEmoji === e ? 'border-brand bg-accent' : 'border-border hover:bg-muted'
                  }`}
                >
                  {e}
                </button>
              ))}
            </div>
            <FieldError errors={shown} field="avatar" />
          </div>
          <label className="flex flex-col gap-1">
            <span className={LABEL}>{t('participants.editor.displayName', { defaultValue: 'Display name' })}</span>
            <input
              value={form.displayName}
              onChange={(e) => set('displayName', e.target.value)}
              placeholder={t('participants.editor.displayNamePh', { defaultValue: 'e.g. Reviewer' })}
              className={INPUT}
            />
            <FieldError errors={shown} field="displayName" />
          </label>
          <label className="flex flex-col gap-1">
            <span className={LABEL}>{t('participants.editor.name', { defaultValue: 'Handle (unique)' })}</span>
            <div className="flex items-center rounded-md border border-border bg-background pl-2">
              <span className="text-xs text-muted-foreground">@</span>
              <input
                value={form.name}
                onChange={(e) => set('name', e.target.value.replace(/^@/, ''))}
                placeholder="reviewer"
                className="w-full bg-transparent px-1 py-1.5 font-mono text-xs text-foreground outline-none"
              />
            </div>
            <FieldError errors={shown} field="name" />
          </label>
        </div>
        <div className="space-y-1">
          <span className={LABEL}>{t('participants.editor.color', { defaultValue: 'Colour' })}</span>
          <div className="flex flex-wrap items-center gap-1.5">
            {COLOR_PRESETS.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => set('color', c)}
                className={`h-6 w-6 rounded-full border-2 ${form.color.toLowerCase() === c.toLowerCase() ? 'border-foreground' : 'border-transparent'}`}
                style={{ background: c }}
                aria-label={c}
              />
            ))}
            <input
              type="color"
              value={/^#[0-9a-fA-F]{6}$/.test(form.color) ? form.color : '#6366F1'}
              onChange={(e) => set('color', e.target.value)}
              className="h-6 w-8 cursor-pointer rounded border border-border bg-transparent"
              aria-label={t('participants.editor.color', { defaultValue: 'Colour' })}
            />
            <input value={form.color} onChange={(e) => set('color', e.target.value)} className={`${FIELD} w-24 font-mono`} />
          </div>
          <FieldError errors={shown} field="color" />
        </div>
        <label className="flex flex-col gap-1">
          <span className={LABEL}>{t('participants.editor.description', { defaultValue: 'Description' })}</span>
          <textarea
            value={form.description}
            onChange={(e) => set('description', e.target.value)}
            rows={2}
            placeholder={t('participants.editor.descriptionPh', {
              defaultValue: 'What it is good at and when to call it, in a sentence or two',
            })}
            className={`${INPUT} resize-y leading-relaxed`}
          />
          <span
            className="flex gap-1.5 rounded-md bg-accent px-2 py-1.5 text-[0.786rem] font-bold text-brand"
            data-testid="description-hint"
          >
            {t('participants.editor.descriptionHint', {
              defaultValue: '💡 naby reads this sentence to decide when to hand work over',
            })}
          </span>
        </label>
      </Section>

      {/* 2 — instructions */}
      <Section
        n={2}
        id="instructions"
        title={t('participants.editor.sec.instructions', { defaultValue: 'Instructions' })}
        sub={t('participants.editor.sec.instructionsSub', { defaultValue: 'system prompt · greeting · examples' })}
      >
        <label className="flex flex-col gap-1">
          <span className={LABEL}>{t('participants.editor.instructions', { defaultValue: 'Instructions' })}</span>
          <textarea
            value={form.instructions}
            onChange={(e) => set('instructions', e.target.value)}
            rows={5}
            placeholder={t('participants.editor.instructionsPh', { defaultValue: 'How this participant speaks and works' })}
            className={`${INPUT} resize-y leading-relaxed`}
          />
          <FieldError errors={shown} field="instructions" />
        </label>
        <label className="flex flex-col gap-1">
          <span className={LABEL}>{t('participants.editor.greeting', { defaultValue: 'Greeting (optional)' })}</span>
          <input
            value={form.greeting}
            onChange={(e) => set('greeting', e.target.value)}
            placeholder={t('participants.editor.greetingPh', { defaultValue: 'One line when it joins' })}
            className={INPUT}
          />
        </label>
        <div className="space-y-1.5">
          <span className={LABEL}>
            {t('participants.editor.examples', {
              defaultValue: 'Example exchanges (up to {{max}})',
              max: PARTICIPANT_LIMITS.examples,
            })}
          </span>
          {form.examples.map((ex, i) => (
            <div key={i} className="grid grid-cols-[1fr_1fr_auto] gap-1.5">
              <input
                value={ex.user}
                onChange={(e) => set('examples', form.examples.map((x, j) => (j === i ? { ...x, user: e.target.value } : x)))}
                placeholder={t('participants.editor.exampleUser', { defaultValue: 'User' })}
                className={INPUT}
              />
              <input
                value={ex.assistant}
                onChange={(e) =>
                  set('examples', form.examples.map((x, j) => (j === i ? { ...x, assistant: e.target.value } : x)))
                }
                placeholder={t('participants.editor.exampleAssistant', { defaultValue: 'Participant' })}
                className={INPUT}
              />
              <button type="button" onClick={() => set('examples', form.examples.filter((_, j) => j !== i))} className={SMALL_BTN}>
                {t('participants.editor.remove', { defaultValue: 'Remove' })}
              </button>
              <div className="col-span-3">
                <FieldError errors={shown} field={`examples.${i}`} />
              </div>
            </div>
          ))}
          <button
            type="button"
            disabled={form.examples.length >= PARTICIPANT_LIMITS.examples}
            onClick={() => set('examples', [...form.examples, { user: '', assistant: '' }])}
            className={SMALL_BTN}
          >
            {t('participants.editor.addExample', { defaultValue: '+ Add example' })}
          </button>
          <FieldError errors={shown} field="examples" />
        </div>
      </Section>

      {/* 3 — knowledge */}
      <Section
        n={3}
        id="knowledge"
        title={t('participants.editor.sec.knowledge', { defaultValue: 'Knowledge' })}
        sub={t('participants.editor.sec.knowledgeSub', { defaultValue: 'text · markdown · always injected or loaded on demand' })}
      >
        {form.knowledge.map((k, i) => {
          const patch = (p: Partial<typeof k>) => set('knowledge', form.knowledge.map((x, j) => (j === i ? { ...x, ...p } : x)));
          return (
            <div key={k.id} className="space-y-1.5 rounded-lg border border-border p-2.5" data-knowledge-item={k.id}>
              <div className="flex items-center gap-1.5">
                <span aria-hidden="true">📄</span>
                <input
                  value={k.title}
                  onChange={(e) => patch({ title: e.target.value })}
                  placeholder={t('participants.editor.knowledgeTitle', { defaultValue: 'Title' })}
                  className={INPUT}
                />
                <div className="flex shrink-0 overflow-hidden rounded-md border border-border text-xs">
                  {(['always', 'on-demand'] as const).map((inj) => (
                    <button
                      key={inj}
                      type="button"
                      onClick={() => patch({ inject: inj })}
                      className={`px-2 py-1 font-semibold ${k.inject === inj ? 'bg-accent text-brand' : 'text-muted-foreground hover:bg-muted'}`}
                    >
                      {inj === 'always'
                        ? t('participants.editor.knowledgeAlways', { defaultValue: 'Always' })
                        : t('participants.editor.knowledgeOnDemand', { defaultValue: 'On demand' })}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => set('knowledge', form.knowledge.filter((_, j) => j !== i))}
                  className={SMALL_BTN}
                >
                  {t('participants.editor.remove', { defaultValue: 'Remove' })}
                </button>
              </div>
              <input
                value={k.keywords}
                onChange={(e) => patch({ keywords: e.target.value })}
                placeholder={t('participants.editor.knowledgeKeywords', {
                  defaultValue: 'Keywords, comma-separated (when set, injected only on a match)',
                })}
                className={INPUT}
              />
              {k.source.kind === 'inline' ? (
                <textarea
                  value={k.source.text}
                  onChange={(e) => patch({ source: { kind: 'inline', text: e.target.value } })}
                  rows={3}
                  placeholder={t('participants.editor.knowledgeText', { defaultValue: 'Content (up to 16 KB)' })}
                  className={`${INPUT} resize-y font-mono leading-relaxed`}
                />
              ) : (
                <p className="text-xs text-muted-foreground">
                  {t('participants.editor.knowledgeFile', { defaultValue: 'File: {{path}}', path: k.source.path })}
                </p>
              )}
              <FieldError errors={shown} field={`knowledge.${i}`} />
            </div>
          );
        })}
        <button
          type="button"
          disabled={form.knowledge.length >= PARTICIPANT_LIMITS.knowledge}
          onClick={() =>
            set('knowledge', [
              ...form.knowledge,
              { id: newKnowledgeId(), title: '', inject: 'always', keywords: '', source: { kind: 'inline', text: '' } },
            ])
          }
          className={SMALL_BTN}
        >
          {t('participants.editor.addKnowledge', {
            defaultValue: '+ Add knowledge ({{count}}/{{max}})',
            count: form.knowledge.length,
            max: PARTICIPANT_LIMITS.knowledge,
          })}
        </button>
        <FieldError errors={shown} field="knowledge" />
      </Section>

      {/* 4 — guardrails */}
      <Section
        n={4}
        id="guardrails"
        title={t('participants.editor.sec.guardrails', { defaultValue: 'Guardrails' })}
        sub={t('participants.editor.sec.guardrailsSub', { defaultValue: 'plain-language policy + tool permissions' })}
      >
        <label className="flex flex-col gap-1">
          <span className={LABEL}>{t('participants.editor.policy', { defaultValue: 'Policy (plain language)' })}</span>
          <textarea
            value={form.policy}
            onChange={(e) => set('policy', e.target.value)}
            rows={2}
            placeholder={t('participants.editor.policyPh', { defaultValue: 'What it must never do, what it must always say' })}
            className={`${INPUT} resize-y leading-relaxed`}
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className={LABEL}>{t('participants.editor.permissionMode', { defaultValue: 'Permission mode' })}</span>
          <select
            value={form.permissionMode}
            onChange={(e) => set('permissionMode', e.target.value === 'plan' ? 'plan' : 'default')}
            className={`${FIELD} w-auto self-start`}
          >
            <option value="default">{t('participants.editor.permDefault', { defaultValue: 'Default (each tool follows your approval rules)' })}</option>
            <option value="plan">{t('participants.editor.permPlan', { defaultValue: 'Plan (read-only)' })}</option>
          </select>
        </label>
        <ParticipantPermissionField
          value={form.permission}
          levels={toolLevels}
          onChange={setPermission}
          customEditor={
            <div className="space-y-1">
              <span className={LABEL}>{t('participants.editor.toolRefs', { defaultValue: 'Allowed tools' })}</span>
              <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-border bg-background p-1.5">
                {form.toolRefs.map((tool) => (
                  <span key={tool} className="flex items-center gap-1 rounded-sm bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
                    {tool}
                    <button
                      type="button"
                      onClick={() => setToolRefs(form.toolRefs.filter((x) => x !== tool))}
                      className="text-muted-foreground hover:text-destructive"
                      aria-label={t('participants.editor.remove', { defaultValue: 'Remove' })}
                    >
                      ×
                    </button>
                  </span>
                ))}
                <input
                  value={toolDraft}
                  onChange={(e) => setToolDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return;
                    if (e.key === 'Enter' || e.key === ',') {
                      e.preventDefault();
                      addTool();
                    }
                  }}
                  onBlur={addTool}
                  placeholder={t('participants.editor.toolRefsPh', { defaultValue: 'Type a tool name, then Enter' })}
                  className="min-w-[10rem] flex-1 bg-transparent px-1 py-0.5 font-mono text-xs text-foreground outline-none"
                />
              </div>
              {toolNames.some((n) => !form.toolRefs.includes(n)) ? (
                <div className="flex flex-wrap items-center gap-1" data-testid="tool-suggestions">
                  <span className="text-[0.714rem] text-muted-foreground">
                    {t('participants.editor.toolSuggest', { defaultValue: 'Available here:' })}
                  </span>
                  {toolNames
                    .filter((n) => !form.toolRefs.includes(n))
                    .map((n) => (
                      <button
                        key={n}
                        type="button"
                        onClick={() => setToolRefs([...form.toolRefs, n])}
                        className="rounded-sm border border-dashed border-border px-1.5 py-0.5 font-mono text-[0.714rem] text-muted-foreground hover:border-brand/45 hover:text-brand"
                      >
                        + {n}
                      </button>
                    ))}
                </div>
              ) : null}
              <p className="text-[0.714rem] text-muted-foreground">
                {t('participants.editor.toolRefsHint', {
                  defaultValue:
                    'Listed tools run without asking; any other tool asks first. MCP tools are named server__tool.',
                })}
              </p>
            </div>
          }
        />
      </Section>

      {/* 5 — external resources */}
      <Section
        n={5}
        id="external"
        title={t('participants.editor.sec.external', { defaultValue: 'External resources' })}
        sub={t('participants.editor.sec.externalSub', { defaultValue: 'MCP servers' })}
      >
        <CheckList
          options={mcpNames.map((name) => ({ name }))}
          selected={form.mcpServers}
          onToggle={(n) => toggleIn('mcpServers', n)}
          empty={t('participants.editor.mcpNone', { defaultValue: 'No MCP servers are set up.' })}
        />
        <p className="text-[0.714rem] text-muted-foreground">
          {t('participants.editor.mcpHint', {
            defaultValue: 'APIs connect through MCP servers only. Pick which of naby’s servers this participant may see.',
          })}
        </p>
      </Section>

      {/* 6 — skills */}
      <Section
        n={6}
        id="skills"
        title={t('participants.editor.sec.skills', { defaultValue: 'Skills' })}
        sub={t('participants.editor.sec.skillsSub', { defaultValue: 'from your harness skills' })}
      >
        <CheckList
          options={skills.map((s) => ({ name: s.name, ...(s.description ? { hint: s.description } : {}) }))}
          selected={form.skills}
          onToggle={(n) => toggleIn('skills', n)}
          empty={t('participants.editor.skillsNone', { defaultValue: 'No skills are set up.' })}
        />
      </Section>

      {/* 7 — model · memory */}
      <Section n={7} id="model" title={t('participants.editor.sec.model', { defaultValue: 'Model · memory' })}>
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1" data-testid="participant-runner">
            <span className={LABEL}>{t('participants.editor.runner', { defaultValue: 'Runs on' })}</span>
            <select
              value={form.runner}
              onChange={(e) => set('runner', e.target.value === 'agy' ? 'agy' : 'naby')}
              className={`${FIELD} w-48`}
            >
              <option value="naby">{t('participants.editor.runnerNaby', { defaultValue: "naby's engine" })}</option>
              <option value="agy">{t('participants.editor.runnerAgy', { defaultValue: 'Antigravity CLI (agy)' })}</option>
            </select>
          </label>
          {form.runner === 'agy' ? (
            <label className="flex flex-col gap-1" data-testid="participant-agy-model">
              <span className={LABEL}>{t('participants.editor.agyModel', { defaultValue: 'agy model' })}</span>
              <select value={form.agyModel} onChange={(e) => set('agyModel', e.target.value)} className={`${FIELD} w-56`}>
                <option value="">{t('participants.editor.agyModelDefault', { defaultValue: "agy's default" })}</option>
                {(agyInfo?.models ?? []).map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
                {form.agyModel && !(agyInfo?.models ?? []).some((m) => m.id === form.agyModel) ? (
                  <option value={form.agyModel}>{form.agyModel}</option>
                ) : null}
              </select>
            </label>
          ) : null}
          {form.runner === 'agy' ? null : (
          <label className="flex flex-col gap-1">
            <span className={LABEL}>{t('participants.editor.model', { defaultValue: 'Model' })}</span>
            <select value={form.model} onChange={(e) => set('model', e.target.value)} className={`${FIELD} w-48`}>
              <option value="">{t('participants.editor.modelSession', { defaultValue: 'Follow the session model' })}</option>
              {modelOptions.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                  {o.hint ? ` — ${o.hint}` : ''}
                </option>
              ))}
              {!modelKnown ? <option value={form.model}>{form.model}</option> : null}
            </select>
          </label>
          )}
          {form.runner === 'agy' ? null : (
          <label className="flex flex-col gap-1">
            <span className={LABEL}>{t('participants.editor.temperature', { defaultValue: 'Temperature (0–2, blank = default)' })}</span>
            <input
              value={form.temperature}
              onChange={(e) => set('temperature', e.target.value.replace(/[^0-9.]/g, ''))}
              inputMode="decimal"
              className={`${FIELD} w-28`}
            />
            <FieldError errors={shown} field="temperature" />
          </label>
          )}
          <label className="flex flex-col gap-1">
            <span className={LABEL}>{t('participants.editor.memoryScope', { defaultValue: 'Memory it reads' })}</span>
            <select
              value={form.memoryScope}
              onChange={(e) => set('memoryScope', e.target.value as MemoryScope)}
              className={`${FIELD} w-auto self-start`}
            >
              <option value="user">{t('agentManager.scope_user', { defaultValue: 'You (all projects)' })}</option>
              <option value="project">{t('agentManager.scope_project', { defaultValue: 'This project' })}</option>
              <option value="org">{t('agentManager.scope_org', { defaultValue: 'Organization' })}</option>
              <option value="session">{t('agentManager.scope_session', { defaultValue: 'This session only' })}</option>
            </select>
          </label>
        </div>
        {form.runner === 'agy' ? (
          <p className="mt-2 text-xs text-muted-foreground" data-testid="participant-agy-note">
            {agyInfo && agyInfo.state !== 'ready'
              ? t('participants.editor.agyNotReady', {
                  defaultValue: 'Antigravity CLI is not ready ({{state}}). Set it up in Settings → AI providers → External agent.',
                  state: agyInfo.state,
                })
              : t('participants.editor.agyNote', {
                  defaultValue:
                    "agy works with its own tools in the session's folder. Each write, command or outside read it asks for is judged by this participant's permission level.",
                })}
          </p>
        ) : null}
        <p className="text-[0.714rem] text-muted-foreground">
          {t('participants.editor.memoryHint', {
            defaultValue: 'A participant reads this memory but never writes to it; only naby learns.',
          })}
        </p>
      </Section>

      {triedSave && errors.length > 0 ? (
        <p className="text-xs font-semibold text-destructive" data-testid="editor-error-summary">
          {t('participants.editor.fixErrors', { defaultValue: 'Fix the marked fields to save.' })}
        </p>
      ) : null}
      <div className="flex justify-end gap-2 border-t border-border pt-3">
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className="text-xs px-3 py-1.5 rounded-md border border-border text-muted-foreground hover:text-foreground disabled:opacity-50"
        >
          {t('participants.editor.cancel', { defaultValue: 'Cancel' })}
        </button>
        {recommendation ? null : (
          <button
            type="button"
            onClick={() => void save()}
            disabled={busy}
            className="text-xs px-3 py-1.5 rounded-md border border-transparent bg-primary font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
            data-testid="participant-save"
          >
            {t('participants.editor.save', { defaultValue: 'Save' })}
          </button>
        )}
      </div>
    </div>
  );
});
