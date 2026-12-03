import { describe, it, expect, beforeAll } from 'vitest';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import i18n from '@cockpit/shared-i18n';
import { ParticipantEditor } from './ParticipantEditor';
import { AgySetupCard, AGY_INSTALL_COMMANDS } from './AgySetupCard';
import { blankParticipantForm, formFromParticipant, participantPutBody } from './participantForm';

/**
 * AGY PARTICIPANTS IN THE EDITOR AND THE SETTINGS CARD (specs/agy-subagent.md
 * §4.1, §4.3): the form reads and writes `profile.runner`, the editor offers the
 * runner choice and hides naby's model when agy runs the speech, and the card
 * ships the official install commands. Rendered statically like the other
 * Settings tests.
 */

const render = (node: ReactNode) => renderToStaticMarkup(<I18nextProvider i18n={i18n}>{node}</I18nextProvider>);
const noop = () => {};

beforeAll(async () => {
  await i18n.changeLanguage('en');
});

const base = {
  id: 'p1',
  name: 'gem',
  systemPrompt: 'Research things.',
  memoryScope: 'user',
  profile: { displayName: 'Gem', avatar: { kind: 'emoji', value: '💎' }, color: '#4f46e5', knowledge: [], guardrails: {}, mcpServers: [], skills: [] },
};

describe('the participant form and profile.runner', () => {
  it('a participant without a runner is naby-run and writes no runner', () => {
    const f = formFromParticipant(base);
    expect(f.runner).toBe('naby');
    expect((participantPutBody(f).profile as Record<string, unknown>).runner).toBeUndefined();
  });

  it('round-trips an agy runner with its model', () => {
    const f = formFromParticipant({ ...base, profile: { ...base.profile, runner: { kind: 'agy', model: 'gemini-4-hydrogen-low' } } });
    expect(f.runner).toBe('agy');
    expect(f.agyModel).toBe('gemini-4-hydrogen-low');
    expect((participantPutBody(f).profile as Record<string, unknown>).runner).toEqual({ kind: 'agy', model: 'gemini-4-hydrogen-low' });
    const dflt = { ...f, agyModel: '' };
    expect((participantPutBody(dflt).profile as Record<string, unknown>).runner).toEqual({ kind: 'agy' });
  });

  it('switching back to naby drops the runner', () => {
    const f = { ...formFromParticipant({ ...base, profile: { ...base.profile, runner: { kind: 'agy' } } }), runner: 'naby' as const };
    expect((participantPutBody(f).profile as Record<string, unknown>).runner).toBeUndefined();
  });
});

describe('the editor', () => {
  it('offers the runner choice; naby-run shows the model and temperature', () => {
    const html = render(<ParticipantEditor initial={blankParticipantForm()} onCancel={noop} onSaved={noop} />);
    expect(html).toContain('data-testid="participant-runner"');
    expect(html).toContain('Antigravity CLI (agy)');
    expect(html).not.toContain('data-testid="participant-agy-model"');
    expect(html).toContain('Temperature');
  });

  it('agy-run shows the agy model and the note, not naby model or temperature', () => {
    const html = render(
      <ParticipantEditor initial={{ ...blankParticipantForm(), runner: 'agy', agyModel: 'gemini-4-hydrogen-high' }} onCancel={noop} onSaved={noop} />,
    );
    expect(html).toContain('data-testid="participant-agy-model"');
    expect(html).toContain('gemini-4-hydrogen-high');
    expect(html).toContain('data-testid="participant-agy-note"');
    expect(html).not.toContain('Temperature');
  });
});

describe('the settings card', () => {
  it('renders and carries the official install commands', () => {
    const html = render(<AgySetupCard isOpen={false} />);
    expect(html).toContain('data-testid="agy-setup-card"');
    expect(html).toContain('Antigravity CLI');
    expect(AGY_INSTALL_COMMANDS.map((c) => c.command)).toEqual([
      'curl -fsSL https://antigravity.google/cli/install.sh | bash',
      'irm https://antigravity.google/cli/install.ps1 | iex',
    ]);
  });
});
