'use client';

/**
 * "New conversation" on mobile: pick a project, get an empty chat in it
 * (specs/mobile-ui.md §6). The session is created by the first message, as on
 * the desktop. Opening a NEW project folder is not offered here: its folder
 * picker would open on the office PC (browser-access §2.6).
 */
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, FolderOpen, Search } from 'lucide-react';
import { fetchProjectsWire, projectSections, searchProjects, type ProjectsWire } from './mobileProjects';
import { MobileSideRail } from './MobileSideRail';

export function MobileProjectPicker({ onPick, onClose, rail = false }: { onPick: (cwd: string) => void; onClose: () => void; /** Folded foldable: Back goes to the side rail (specs/mobile-ui.md §4.4). */ rail?: boolean }) {
  const { t } = useTranslation();
  const [wire, setWire] = useState<ProjectsWire | null>(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState('');

  useEffect(() => {
    let alive = true;
    void fetchProjectsWire().then((w) => {
      if (!alive) return;
      if (w) setWire(w);
      else setFailed(true);
    });
    return () => {
      alive = false;
    };
  }, []);

  const sections = useMemo(() => {
    if (!wire) return [];
    if (query.trim()) return [{ key: 'search', title: null, projects: searchProjects(wire, query) }];
    return projectSections(wire, {
      recent: t('mobile.newChat.recent', { defaultValue: 'Recent' }),
      others: t('mobile.newChat.others', { defaultValue: 'Other projects' }),
    });
  }, [wire, query, t]);

  const backLabel = t('common.back', { defaultValue: 'Back' });
  const title = t('mobile.newChat.title', { defaultValue: 'New conversation' });
  return (
    <div className={`flex h-full bg-card ${rail ? 'flex-row' : 'flex-col'}`} data-testid="mobile-project-picker">
    <div className={rail ? 'flex min-w-0 flex-1 flex-col pt-[env(safe-area-inset-top)]' : 'contents'}>
      {rail && <div className="flex-shrink-0 px-4 pb-1 pt-3 text-sm font-semibold">{title}</div>}
      {!rail && (
      <div className="flex flex-shrink-0 items-center gap-1 border-b border-border bg-card px-2 py-2 pt-[max(0.5rem,env(safe-area-inset-top))]">
        <button
          type="button"
          onClick={onClose}
          aria-label={t('common.back', { defaultValue: 'Back' })}
          className="flex h-11 w-11 items-center justify-center rounded-lg text-muted-foreground active:bg-accent"
        >
          <ChevronLeft className="h-6 w-6" />
        </button>
        <div className="text-sm font-medium">{title}</div>
      </div>
      )}

      <div className="flex-shrink-0 px-3 py-2">
        <div className="flex items-center gap-2 rounded-xl border border-border bg-background px-3">
          <Search className="h-4 w-4 text-muted-foreground" aria-hidden />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('mobile.newChat.search', { defaultValue: 'Search projects' })}
            className="h-11 min-w-0 flex-1 bg-transparent text-base outline-none"
            data-testid="mobile-project-search"
          />
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto pb-[env(safe-area-inset-bottom)]">
        {failed ? (
          <p className="px-4 py-6 text-center text-sm text-muted-foreground">
            {t('mobile.newChat.loadFailed', { defaultValue: 'Could not load the project list.' })}
          </p>
        ) : !wire ? (
          <p className="px-4 py-6 text-center text-sm text-muted-foreground">…</p>
        ) : sections.every((s) => s.projects.length === 0) ? (
          <p className="px-4 py-6 text-center text-sm text-muted-foreground">
            {query.trim()
              ? t('mobile.newChat.noMatch', { defaultValue: 'No project matches.' })
              : t('mobile.newChat.empty', { defaultValue: 'No projects yet. Open a project folder in naby on the office PC first.' })}
          </p>
        ) : (
          sections.map((s) => (
            <div key={s.key}>
              {s.title && <div className="px-4 pb-1 pt-3 text-xs font-medium text-muted-foreground">{s.title}</div>}
              {s.projects.map((p) => (
                <button
                  key={p.cwd}
                  type="button"
                  onClick={() => onPick(p.cwd)}
                  className="flex min-h-[52px] w-full items-center gap-3 px-4 py-2 text-left active:bg-accent"
                  data-testid="mobile-project-row"
                >
                  <FolderOpen className="h-5 w-5 flex-shrink-0 text-muted-foreground" aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{p.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">{p.cwd}</span>
                  </span>
                </button>
              ))}
            </div>
          ))
        )}
      </div>
    </div>
    {rail && <MobileSideRail top={[{ key: 'back', icon: ChevronLeft, label: backLabel, onClick: onClose, testId: 'rail-back' }]} />}
    </div>
  );
}
