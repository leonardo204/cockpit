'use client'

/**
 * Settings › 음성 (specs/speech-input.md §8) — two panels, mounted as two
 * sections of the Settings modal's voice tab:
 *
 *   SpeechSettingsPanel   on/off, the model (download / cancel / delete), the
 *                         microphone, the silence that ends a recording, send on
 *                         end, correction on/off
 *   SpeechGlossaryPanel   the user's half of the correction glossary
 *
 * Every switch applies at once (and reaches the composer in its own frame through
 * the settings BroadcastChannel). The glossary has a Save button: it is typed
 * text, and saving on every keystroke would rewrite the row under the user.
 *
 * Flat, like the other settings panels: muted description, then the controls.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { desktopBridge } from '@cockpit/shared-utils'
import { toast } from '@cockpit/shared-ui'
import { useSpeechSettings, type GlossaryRow } from './speechSettings'
import type { SpeechStatus } from './useSpeechInput'

type Result<T> = { ok: true; value: T } | { ok: false; error: { message: string } }
type ModelBridge = {
  status(): Promise<Result<SpeechStatus>>
  download(): Promise<Result<SpeechStatus>>
  cancelDownload(): Promise<Result<null>>
  deleteModel(): Promise<Result<SpeechStatus>>
  onEvent(fn: (e: unknown) => void): () => void
}

const SELECT = 'text-xs px-2 py-1 rounded border border-border bg-background text-foreground'
const INPUT = 'text-xs px-2 py-1 rounded border border-border bg-background text-foreground min-w-0'
const BUTTON = 'text-xs px-2.5 py-1 rounded border border-border hover:bg-accent disabled:opacity-40'

function useModelStatus() {
  const bridge = useMemo(() => desktopBridge<{ speech?: ModelBridge }>()?.speech, [])
  const [status, setStatus] = useState<SpeechStatus | undefined>()
  useEffect(() => {
    if (!bridge) return
    let alive = true
    const refresh = () =>
      void bridge.status().then((r) => {
        if (alive && r.ok) setStatus(r.value)
      })
    refresh()
    const off = bridge.onEvent((raw) => {
      const e = raw as { kind?: string; status?: SpeechStatus }
      if (e.kind === 'status' && e.status) setStatus(e.status)
    })
    return () => {
      alive = false
      off()
    }
  }, [bridge])
  // Same backstop as the composer: poll while a download runs.
  const downloading = status?.model === 'downloading'
  useEffect(() => {
    if (!bridge || !downloading) return
    const timer = setInterval(() => {
      void bridge.status().then((r) => r.ok && setStatus(r.value))
    }, 2_000)
    return () => clearInterval(timer)
  }, [bridge, downloading])
  return { bridge, status, setStatus }
}

function useMicrophones(): { id: string; label: string }[] {
  const [mics, setMics] = useState<{ id: string; label: string }[]>([])
  useEffect(() => {
    const md = globalThis.navigator?.mediaDevices
    if (!md?.enumerateDevices) return
    const load = () =>
      void md.enumerateDevices().then((all) => {
        setMics(
          all
            .filter((d) => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default')
            .map((d, i) => ({ id: d.deviceId, label: d.label || `Microphone ${i + 1}` })),
        )
      })
    load()
    md.addEventListener?.('devicechange', load)
    return () => md.removeEventListener?.('devicechange', load)
  }, [])
  return mics
}

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 py-1.5">
      <div className="min-w-0">
        <div className="text-xs text-foreground">{label}</div>
        {hint ? <div className="text-[0.714rem] text-muted-foreground">{hint}</div> : null}
      </div>
      <div className="flex items-center gap-2">{children}</div>
    </div>
  )
}

export function SpeechSettingsPanel() {
  const { t } = useTranslation()
  const { settings, save } = useSpeechSettings()
  const { bridge, status, setStatus } = useModelStatus()
  const mics = useMicrophones()

  const modelLine = !bridge
    ? t('speech.settings.desktopOnly', { defaultValue: 'Voice input works in the desktop app only.' })
    : !status
      ? '…'
      : status.model === 'ready'
        ? t('speech.settings.modelReady', { defaultValue: 'Downloaded ({{size}})', size: `${Math.round(status.modelBytes / 1_000_000)}MB` })
        : status.model === 'downloading'
          ? t('speech.settings.modelDownloading', {
              defaultValue: 'Downloading… {{pct}}%',
              pct: status.download ? Math.floor((status.download.received / status.download.total) * 100) : 0,
            })
          : t('speech.settings.modelMissing', { defaultValue: 'Not downloaded ({{size}})', size: `${Math.round(status.modelBytes / 1_000_000)}MB` })

  const onDelete = useCallback(async () => {
    if (!bridge) return
    const r = await bridge.deleteModel()
    if (r.ok) {
      setStatus(r.value)
      toast(t('speech.settings.modelDeleted', { defaultValue: 'The speech model was removed.' }), 'info')
    }
  }, [bridge, setStatus, t])

  return (
    <div className="max-w-xl">
      <p className="mb-3 text-xs text-muted-foreground">
        {t('speech.settings.intro', {
          defaultValue:
            'Speak into the mic in the message box and this computer transcribes it. Audio never leaves the computer; before sending, Haiku fixes recognition errors only.',
        })}
      </p>

      <Row label={t('speech.settings.enabled', { defaultValue: 'Voice input' })} hint={t('speech.settings.enabledHint', { defaultValue: 'Shows the mic button in the message box.' })}>
        <input type="checkbox" checked={settings.enabled} onChange={(e) => void save({ enabled: e.target.checked })} data-testid="speech-setting-enabled" />
      </Row>

      <Row label={t('speech.settings.model', { defaultValue: 'Speech model' })} hint={modelLine}>
        {bridge && status?.model === 'downloading' && (
          <button type="button" className={BUTTON} onClick={() => void bridge.cancelDownload()}>
            {t('common.cancel', { defaultValue: 'Cancel' })}
          </button>
        )}
        {bridge && status && (status.model === 'missing' || status.model === 'corrupt') && (
          <button
            type="button"
            className={BUTTON}
            onClick={() => void bridge.download().then((r) => r.ok && setStatus(r.value))}
            data-testid="speech-setting-download"
          >
            {t('speech.download', { defaultValue: 'Download' })}
          </button>
        )}
        {bridge && status?.model === 'ready' && (
          <button type="button" className={BUTTON} onClick={() => void onDelete()} data-testid="speech-setting-delete">
            {t('speech.settings.deleteModel', { defaultValue: 'Remove' })}
          </button>
        )}
      </Row>

      <Row label={t('speech.settings.mic', { defaultValue: 'Microphone' })}>
        <select className={SELECT} value={settings.micDeviceId} onChange={(e) => void save({ micDeviceId: e.target.value })}>
          <option value="">{t('speech.settings.micDefault', { defaultValue: 'System default' })}</option>
          {mics.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </select>
      </Row>

      <Row label={t('speech.settings.silence', { defaultValue: 'Stop after silence' })} hint={t('speech.settings.silenceHint', { defaultValue: 'How long a pause ends a recording.' })}>
        <select className={SELECT} value={settings.silenceMs} onChange={(e) => void save({ silenceMs: Number(e.target.value) })}>
          {[1000, 1500, 2000, 3000, 4000, 5000].map((ms) => (
            <option key={ms} value={ms}>
              {t('speech.settings.seconds', { defaultValue: '{{n}} s', n: ms / 1000 })}
            </option>
          ))}
        </select>
      </Row>

      <Row label={t('speech.settings.autoSend', { defaultValue: 'Send when the recording ends' })} hint={t('speech.settings.autoSendHint', { defaultValue: 'Off: the text waits in the message box for you to check and send.' })}>
        <input type="checkbox" checked={settings.autoSend} onChange={(e) => void save({ autoSend: e.target.checked })} data-testid="speech-setting-autosend" />
      </Row>

      <Row label={t('speech.settings.correction', { defaultValue: 'Correct with Haiku before sending' })} hint={t('speech.settings.correctionHint', { defaultValue: 'Needs an Anthropic key or a Claude sign-in. Off: dictated text is sent as transcribed.' })}>
        <input type="checkbox" checked={settings.correction} onChange={(e) => void save({ correction: e.target.checked })} data-testid="speech-setting-correction" />
      </Row>
    </div>
  )
}

type DraftRow = { written: string; heard: string }

const toDraft = (rows: GlossaryRow[]): DraftRow[] => rows.map((r) => ({ written: r.written, heard: (r.heard ?? []).join(', ') }))
const fromDraft = (rows: DraftRow[]): GlossaryRow[] =>
  rows
    .map((r) => ({ written: r.written.trim(), heard: r.heard.split(',').map((h) => h.trim()).filter(Boolean) }))
    .filter((r) => r.written)
    .map((r) => (r.heard.length ? r : { written: r.written }))

export function SpeechGlossaryPanel() {
  const { t } = useTranslation()
  const { settings, loaded, save } = useSpeechSettings()
  const [rows, setRows] = useState<DraftRow[]>([])
  const [dirty, setDirty] = useState(false)

  useEffect(() => {
    if (loaded && !dirty) setRows(toDraft(settings.glossary))
  }, [loaded, dirty, settings.glossary])

  const update = (i: number, patch: Partial<DraftRow>) => {
    setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)))
    setDirty(true)
  }

  return (
    <div className="max-w-xl">
      <p className="mb-3 text-xs text-muted-foreground">
        {t('speech.glossary.intro', {
          defaultValue:
            'Names the transcription keeps getting wrong. Correction uses these spellings. Skill, MCP server and project names are included automatically.',
        })}
      </p>
      <div className="flex flex-col gap-1.5">
        {rows.map((r, i) => (
          <div key={i} className="flex items-center gap-2">
            <input
              className={`${INPUT} w-40`}
              value={r.written}
              placeholder={t('speech.glossary.written', { defaultValue: 'Spelling (e.g. Confluence)' })}
              onChange={(e) => update(i, { written: e.target.value })}
            />
            <input
              className={`${INPUT} flex-1`}
              value={r.heard}
              placeholder={t('speech.glossary.heard', { defaultValue: 'Heard as, comma separated (e.g. 콘플루언스)' })}
              onChange={(e) => update(i, { heard: e.target.value })}
            />
            <button
              type="button"
              className={BUTTON}
              onClick={() => {
                setRows((rs) => rs.filter((_, j) => j !== i))
                setDirty(true)
              }}
              aria-label={t('speech.glossary.remove', { defaultValue: 'Remove' })}
            >
              ✕
            </button>
          </div>
        ))}
      </div>
      <div className="mt-2 flex gap-2">
        <button
          type="button"
          className={BUTTON}
          onClick={() => {
            setRows((rs) => [...rs, { written: '', heard: '' }])
            setDirty(true)
          }}
          data-testid="speech-glossary-add"
        >
          {t('speech.glossary.add', { defaultValue: 'Add' })}
        </button>
        <button
          type="button"
          className={BUTTON}
          disabled={!dirty}
          onClick={() =>
            void save({ glossary: fromDraft(rows) }).then((next) => {
              if (!next) return
              setDirty(false)
              toast(t('speech.glossary.saved', { defaultValue: 'Glossary saved.' }), 'success')
            })
          }
          data-testid="speech-glossary-save"
        >
          {t('common.save', { defaultValue: 'Save' })}
        </button>
      </div>
    </div>
  )
}
