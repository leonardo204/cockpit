'use client';

/**
 * THE SETTINGS NAVIGATION (settings-ia-reorg §3.6, 2026-12-17).
 *
 * The user's reference was Aside's settings: a search box, a few labelled
 * groups, and each row a coloured icon tile with a plain name. The list had
 * grown to eleven emoji rows in one column, and "연결" held MCP servers,
 * Telegram and Teams on one long page — "too cluttered". Now:
 *
 *   (top)       일반 · 계정과 동기화 (preview only)
 *   에이전트     나비 · 예약 작업 · AI 모델 · 기억 · 하네스 · 권한
 *   연결        MCP 서버 · Teams · 텔레그램 · 원격 접속 · 음성 입력
 *   (bottom)    정보
 *
 * SEARCH matches a row's name and the words for what is on its page (theme,
 * Tailscale, API key…), so a setting is found without knowing which tab holds
 * it. Icons are lucide line icons on a coloured tile — single glyphs that
 * render the same on every platform, unlike the emoji they replace.
 *
 * Pure model + two renderers (the side column and the phone's list), so the
 * modal keeps owning only which section is open.
 */
import {
  Bot,
  Brain,
  CalendarClock,
  Cpu,
  Info,
  Mic,
  Plug,
  Puzzle,
  RefreshCw,
  Search,
  Send,
  Settings as SettingsIcon,
  Shield,
  Smartphone,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';

export type SettingsSectionId =
  | 'general'
  | 'sync'
  | 'agents'
  | 'scheduled'
  | 'provider'
  | 'memory'
  | 'harness'
  | 'permissions'
  | 'connections'
  | 'teams'
  | 'telegram'
  | 'remote'
  | 'voice'
  | 'about';

export type SettingsNavItem = {
  id: SettingsSectionId;
  labelKey: string;
  Icon: LucideIcon;
  /** The tile's colour (a Tailwind background class). */
  tone: string;
  /** Words for what the page holds, for the search box (both languages). */
  keywords: string[];
};

export type SettingsNavGroup = { titleKey?: string; items: SettingsNavItem[] };

export const SETTINGS_NAV: SettingsNavGroup[] = [
  {
    items: [
      { id: 'general', labelKey: 'settings.general', Icon: SettingsIcon, tone: 'bg-slate-500', keywords: ['테마', '언어', '글꼴', '폰트', '폴더', '알림', '팝업', 'theme', 'language', 'font', 'folder', 'dark', 'light', 'notification'] },
      { id: 'sync', labelKey: 'sync.title', Icon: RefreshCw, tone: 'bg-blue-500', keywords: ['동기화', '기기', '계정', '복구', 'sync', 'device', 'account', 'recovery'] },
    ],
  },
  {
    titleKey: 'settings.groupAgent',
    items: [
      { id: 'agents', labelKey: 'agentManager.title', Icon: Bot, tone: 'bg-violet-500', keywords: ['나비', '에이전트', '지침', '참가자', 'agent', 'instructions', 'persona'] },
      { id: 'scheduled', labelKey: 'scheduledTasks.title', Icon: CalendarClock, tone: 'bg-cyan-600', keywords: ['예약', '스케줄', '반복', '정기', '매일', '크론', 'schedule', 'scheduled', 'cron', 'recurring', 'task'] },
      { id: 'provider', labelKey: 'settings.navProvider', Icon: Cpu, tone: 'bg-indigo-500', keywords: ['모델', '엔진', 'API 키', 'Claude', 'OpenAI', 'Gemini', '임베딩', '의미 검색', 'model', 'engine', 'key', 'embedding', 'semantic'] },
      { id: 'memory', labelKey: 'memoryReview.title', Icon: Brain, tone: 'bg-emerald-500', keywords: ['기억', '학습', '메모리', 'memory', 'learning'] },
      { id: 'harness', labelKey: 'harnessReview.title', Icon: Puzzle, tone: 'bg-orange-500', keywords: ['스킬', '명령', '하네스', '조직', 'skill', 'command', 'harness', 'org'] },
      { id: 'permissions', labelKey: 'policyManager.title', Icon: Shield, tone: 'bg-zinc-500', keywords: ['권한', '승인', '허용', '정책', 'permission', 'approve', 'policy'] },
    ],
  },
  {
    titleKey: 'settings.groupConnect',
    items: [
      { id: 'connections', labelKey: 'settings.navMcp', Icon: Plug, tone: 'bg-amber-500', keywords: ['MCP', '도구', 'Atlassian', 'Confluence', 'Jira', 'Skill Hub', '스킬 허브', 'CIC', 'Aside', 'server', 'tool'] },
      { id: 'teams', labelKey: 'settings.navTeams', Icon: Users, tone: 'bg-[#5b5fc7]', keywords: ['Teams', '팀즈', '브리핑', '저장 공간', '색인', 'briefing', 'storage', 'index'] },
      { id: 'telegram', labelKey: 'settings.navTelegram', Icon: Send, tone: 'bg-sky-500', keywords: ['텔레그램', '봇', 'Telegram', 'bot'] },
      { id: 'remote', labelKey: 'settings.remote', Icon: Smartphone, tone: 'bg-teal-500', keywords: ['원격', '브라우저', '휴대폰', 'Tailscale', 'remote', 'browser', 'phone'] },
      { id: 'voice', labelKey: 'settings.voice', Icon: Mic, tone: 'bg-rose-500', keywords: ['음성', '마이크', '받아쓰기', 'voice', 'microphone', 'speech'] },
    ],
  },
  {
    items: [{ id: 'about', labelKey: 'settings.about', Icon: Info, tone: 'bg-gray-500', keywords: ['버전', '업데이트', '실험', 'version', 'update', 'experimental'] }],
  },
];

export const SETTINGS_NAV_ITEMS: SettingsNavItem[] = SETTINGS_NAV.flatMap((g) => g.items);

export function isSettingsSectionId(id: string): id is SettingsSectionId {
  return SETTINGS_NAV_ITEMS.some((i) => i.id === id);
}

/** The groups a search leaves, in order; empty groups dropped. */
export function filterSettingsNav(
  groups: SettingsNavGroup[],
  query: string,
  label: (item: SettingsNavItem) => string,
  visible: (id: SettingsSectionId) => boolean,
): SettingsNavGroup[] {
  const q = query.trim().toLowerCase();
  return groups
    .map((g) => ({
      ...g,
      items: g.items.filter(
        (i) => visible(i.id) && (!q || label(i).toLowerCase().includes(q) || i.keywords.some((k) => k.toLowerCase().includes(q))),
      ),
    }))
    .filter((g) => g.items.length > 0);
}

function Tile({ item, size = 'md' }: { item: SettingsNavItem; size?: 'md' | 'lg' }) {
  const box = size === 'lg' ? 'h-8 w-8 rounded-[9px]' : 'h-6 w-6 rounded-[7px]';
  const icon = size === 'lg' ? 'h-[18px] w-[18px]' : 'h-[15px] w-[15px]';
  return (
    <span aria-hidden className={`flex shrink-0 items-center justify-center text-white ${box} ${item.tone}`}>
      <item.Icon className={icon} strokeWidth={2.2} />
    </span>
  );
}

export function SettingsNavSearch({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { t } = useTranslation();
  return (
    <label className="flex items-center gap-2 rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm text-muted-foreground focus-within:border-brand">
      <Search className="h-4 w-4 shrink-0" aria-hidden />
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={t('settings.search')}
        aria-label={t('settings.search')}
        data-testid="settings-search"
        className="min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-muted-foreground"
      />
    </label>
  );
}

/** The side column: groups with small headings, one tile + name per row. */
export function SettingsNavList({
  groups,
  active,
  onPick,
  variant = 'side',
}: {
  groups: SettingsNavGroup[];
  active?: SettingsSectionId;
  onPick: (id: SettingsSectionId) => void;
  variant?: 'side' | 'phone';
}) {
  const { t } = useTranslation();
  const phone = variant === 'phone';
  if (groups.length === 0) {
    return <p className="px-3 py-4 text-sm text-muted-foreground" data-testid="settings-search-empty">{t('settings.searchNone')}</p>;
  }
  return (
    <div className={phone ? 'space-y-4' : 'space-y-3'} data-testid="settings-nav">
      {groups.map((g, gi) => (
        <div key={g.titleKey ?? `g${gi}`}>
          {g.titleKey && (
            <div className={`px-3 pb-1 text-xs font-medium text-muted-foreground ${phone ? 'pt-1' : ''}`}>{t(g.titleKey)}</div>
          )}
          <ul className="space-y-0.5">
            {g.items.map((item) => {
              const on = item.id === active;
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => onPick(item.id)}
                    data-testid={`settings-nav-${item.id}`}
                    aria-current={on ? 'page' : undefined}
                    className={`flex w-full items-center gap-2.5 rounded-lg text-left transition-colors ${
                      phone ? 'min-h-[52px] px-4 text-sm' : 'px-2.5 py-1.5 text-sm'
                    } ${on ? 'bg-accent font-medium text-foreground' : 'text-foreground/85 hover:bg-secondary'}`}
                  >
                    <Tile item={item} size={phone ? 'lg' : 'md'} />
                    <span className="flex-1 truncate">{t(item.labelKey)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );
}
