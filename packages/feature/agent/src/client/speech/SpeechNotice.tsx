/**
 * The chat-side face of the correction layer (specs/speech-input.md §5.7).
 *
 *   SpeechPendingBubble   while Haiku corrects: the dictated text, faded, in the
 *                         user's bubble position, with "교정하는 중입니다…" under it.
 *   SpeechNotice          under a sent dictated bubble: what the correction did,
 *                         the replaced words ("콘플루언스 → Confluence"), and a
 *                         toggle for the recogniser's original text.
 *
 * The bubble above a SpeechNotice holds the CORRECTED text — what the model was
 * given. The notice is how the user checks what naby understood.
 */
import { memo, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2, Mic } from 'lucide-react'
import { correctionPairs, type SpeechMeta } from './speechCorrection'

const MAX_PAIRS = 4

export const SpeechPendingBubble = memo(function SpeechPendingBubble({ raw }: { raw: string }) {
  const { t } = useTranslation()
  return (
    <div className="mb-4 flex w-full flex-col items-end px-4" data-testid="speech-pending">
      <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl bg-brand/10 px-4 py-2 text-foreground opacity-60">
        {raw}
      </div>
      <div className="mt-1 flex items-center gap-1 px-1 text-[0.786rem] text-muted-foreground">
        <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
        <span>🎤 {t('speech.notice.correcting', { defaultValue: 'Correcting voice input…' })}</span>
      </div>
    </div>
  )
})

export const SpeechNotice = memo(function SpeechNotice({ speech, content }: { speech: SpeechMeta; content: string }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const pairs = useMemo(
    () => (speech.status === 'applied' ? correctionPairs(speech.raw, content) : []),
    [speech.status, speech.raw, content],
  )
  const differs = speech.raw.trim() !== content.trim()

  const label =
    speech.status === 'applied'
      ? t('speech.notice.applied', { defaultValue: 'Corrected' })
      : speech.status === 'fallback'
        ? t('speech.notice.fallback', { defaultValue: 'Could not correct — sent as transcribed' })
        : speech.status === 'skipped'
          ? t('speech.notice.skipped', { defaultValue: 'Sent as transcribed, without correction' })
          : t('speech.notice.voice', { defaultValue: 'Voice input' })

  return (
    <div className="mt-1 flex max-w-[85%] flex-col items-end px-1 text-[0.786rem] text-muted-foreground" data-testid="speech-notice">
      <div className="flex flex-wrap items-center justify-end gap-x-1 gap-y-0.5">
        <Mic className="h-3 w-3" aria-hidden />
        <span>{label}</span>
        {pairs.length > 0 && (
          <span className="text-muted-foreground/80" data-testid="speech-notice-pairs">
            :{' '}
            {pairs.slice(0, MAX_PAIRS).map((p, i) => (
              <span key={i}>
                {i > 0 && ', '}
                <span className="line-through opacity-70">{p.from || '∅'}</span>
                {' → '}
                <span className="text-foreground">{p.to || '∅'}</span>
              </span>
            ))}
            {pairs.length > MAX_PAIRS && ` …`}
          </span>
        )}
        {differs && (
          <>
            <span aria-hidden>·</span>
            <button
              type="button"
              className="underline-offset-2 hover:text-foreground hover:underline"
              onClick={() => setOpen((v) => !v)}
              data-testid="speech-notice-toggle"
            >
              {open
                ? t('speech.notice.hideOriginal', { defaultValue: 'Hide original' })
                : t('speech.notice.showOriginal', { defaultValue: 'Show original' })}
            </button>
          </>
        )}
      </div>
      {open && differs && (
        <div className="mt-1 whitespace-pre-wrap break-words rounded-md border border-border bg-muted/30 px-3 py-1.5 text-left">
          {speech.raw}
        </div>
      )}
    </div>
  )
})
