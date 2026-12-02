// Chips for files attached by path (specs/chat-file-attachments.md §3.2, §3.6):
// in the composer (removable) and on a sent user message (read-only).
import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { File as FileIcon, Folder, X } from 'lucide-react';
import { attachedFileName, formatFileSize } from '../shared/attachedFiles';

export type FileChip = { id?: string; path: string; size?: number; folder?: boolean; note?: string };

export const AttachedFileChips = memo(function AttachedFileChips({
  files,
  onRemove,
  disabled,
  className,
}: {
  files: readonly FileChip[];
  onRemove?: (path: string) => void;
  disabled?: boolean;
  className?: string;
}) {
  const { t } = useTranslation();
  if (files.length === 0) return null;
  return (
    <div className={`flex flex-wrap gap-1.5 ${className ?? ''}`} data-testid="attached-file-chips">
      {files.map((f) => {
        // A sent message carries the size only inside its note ("2.3 MB, modified …").
        const noted = f.note?.split(',')[0]?.trim() ?? '';
        const size = f.folder
          ? ''
          : typeof f.size === 'number'
            ? formatFileSize(f.size)
            : noted && !noted.startsWith('modified') && noted !== 'folder'
              ? noted
              : '';
        return (
          <span
            key={f.id ?? f.path}
            title={f.path}
            className="inline-flex max-w-[16rem] items-center gap-1.5 rounded-lg border border-border bg-muted/60 px-2 py-1 text-xs text-foreground"
          >
            {f.folder ? (
              <Folder className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
            ) : (
              <FileIcon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
            )}
            <span className="truncate">{attachedFileName(f.path)}</span>
            {size && <span className="shrink-0 text-muted-foreground">{size}</span>}
            {onRemove && (
              <button
                type="button"
                disabled={disabled}
                onClick={() => onRemove(f.path)}
                className="-mr-0.5 rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"
                aria-label={t('chat.removeAttachedFile', { defaultValue: 'Remove attached file' })}
              >
                <X className="h-3 w-3" aria-hidden />
              </button>
            )}
          </span>
        );
      })}
    </div>
  );
});
