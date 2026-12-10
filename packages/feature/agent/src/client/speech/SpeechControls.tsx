/**
 * The composer's voice controls (specs/speech-input.md §4.1–4.2):
 *
 *   model missing      mic button → a small "download the model?" prompt
 *   downloading        a percentage; click to cancel
 *   ready, idle        mic button → start recording
 *   starting           spinner
 *   recording          small waveform + stop (■)
 *
 * Renders nothing outside the desktop app. The send button stays the composer's
 * own; ChatInput decides what it does while recording.
 */
import { memo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2, Mic, Square } from 'lucide-react'
import type { SpeechInput } from './useSpeechInput'

const ICON_BTN =
  'p-2 text-muted-foreground hover:text-foreground hover:bg-accent active:bg-muted active:scale-95 rounded-lg transition-all disabled:opacity-40'

function formatMb(bytes: number): string {
  return `${Math.round(bytes / 1_000_000)}MB`
}

export const Waveform = memo(function Waveform({ levels }: { levels: number[] }) {
  return (
    <div className="flex h-6 items-center gap-[2px] px-1" aria-hidden data-testid="speech-waveform">
      {levels.map((l, i) => (
        <span
          key={i}
          className="w-[2px] rounded-full bg-foreground/70"
          style={{ height: `${Math.max(2, Math.round(l * 22))}px` }}
        />
      ))}
    </div>
  )
})

export const SpeechControls = memo(function SpeechControls({
  speech,
  disabled,
  enabled = true,
}: {
  speech: SpeechInput
  disabled?: boolean
  /** Settings › 음성 › 사용. Off hides the mic unless a recording is under way. */
  enabled?: boolean
}) {
  const { t } = useTranslation()
  const [askDownload, setAskDownload] = useState(false)
  const { available, status, phase } = speech
  if (!available || !status) return null
  if (!enabled && phase === 'idle') return null

  if (status.model === 'downloading') {
    const pct = status.download ? Math.floor((status.download.received / status.download.total) * 100) : 0
    return (
      <button
        type="button"
        onClick={speech.cancelDownload}
        className={`${ICON_BTN} flex items-center gap-1 text-xs tabular-nums`}
        title={t('speech.downloadingCancel', { defaultValue: 'Downloading the speech model — click to cancel' })}
        data-testid="speech-downloading"
      >
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
        {pct}%
      </button>
    )
  }

  if (status.model !== 'ready') {
    return (
      <div className="relative">
        <button
          type="button"
          onClick={() => setAskDownload((v) => !v)}
          disabled={disabled}
          className={ICON_BTN}
          title={t('speech.mic', { defaultValue: 'Voice input' })}
          aria-label={t('speech.mic', { defaultValue: 'Voice input' })}
          data-testid="speech-mic"
        >
          <Mic className="h-5 w-5" aria-hidden />
        </button>
        {askDownload && (
          <div
            className="absolute bottom-full right-0 z-30 mb-2 w-72 rounded-lg border border-border bg-popover p-3 text-sm text-popover-foreground shadow-lg"
            data-testid="speech-download-prompt"
          >
            <p className="mb-3 leading-relaxed">
              {t('speech.downloadPrompt', {
                defaultValue:
                  'Voice input needs a one-time download of the speech model ({{size}}). Speech is transcribed on this computer only.',
                size: formatMb(status.modelBytes),
              })}
            </p>
            <div className="flex justify-end gap-2">
              <button type="button" className="rounded-md px-3 py-1 hover:bg-accent" onClick={() => setAskDownload(false)}>
                {t('common.cancel', { defaultValue: 'Cancel' })}
              </button>
              <button
                type="button"
                className="rounded-md bg-brand px-3 py-1 text-primary-foreground hover:opacity-90"
                onClick={() => {
                  setAskDownload(false)
                  void speech.download()
                }}
                data-testid="speech-download-confirm"
              >
                {t('speech.download', { defaultValue: 'Download' })}
              </button>
            </div>
          </div>
        )}
      </div>
    )
  }

  if (phase === 'finishing') {
    return (
      <span className={`${ICON_BTN} pointer-events-none`} aria-busy>
        <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
      </span>
    )
  }

  if (phase === 'starting') {
    // The mic is already live (audio is buffered); only the engine is loading.
    // Waveform so the user sees it hears them, spinner for the loading, and a
    // cancel instead of stop — there is no stream to finish yet.
    return (
      <div className="flex items-center gap-1" aria-busy>
        <Waveform levels={speech.levels} />
        <button
          type="button"
          onClick={speech.cancel}
          className={ICON_BTN}
          title={t('speech.cancelStarting', { defaultValue: 'Cancel' })}
          aria-label={t('speech.cancelStarting', { defaultValue: 'Cancel' })}
          data-testid="speech-starting"
        >
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
        </button>
      </div>
    )
  }

  if (phase === 'recording') {
    return (
      <div className="flex items-center gap-1">
        <Waveform levels={speech.levels} />
        <button
          type="button"
          onClick={() => void speech.stop('manual')}
          className={`${ICON_BTN} text-foreground`}
          title={t('speech.stop', { defaultValue: 'Stop recording' })}
          aria-label={t('speech.stop', { defaultValue: 'Stop recording' })}
          data-testid="speech-stop"
        >
          <Square className="h-4 w-4 fill-current" aria-hidden />
        </button>
      </div>
    )
  }

  return (
    <button
      type="button"
      onClick={() => void speech.start()}
      onPointerEnter={speech.prewarm}
      onFocus={speech.prewarm}
      disabled={disabled}
      className={ICON_BTN}
      title={t('speech.mic', { defaultValue: 'Voice input' })}
      aria-label={t('speech.mic', { defaultValue: 'Voice input' })}
      data-testid="speech-mic"
    >
      <Mic className="h-5 w-5" aria-hidden />
    </button>
  )
})
