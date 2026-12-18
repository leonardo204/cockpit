// The schedule approval card (specs/scheduled-tasks.md §2.8), pinned on the
// source of ToolApprovalPrompt.tsx the way crossProjectApproval.test.tsx pins
// its card: the prompt is driven by window events from a live stream, which a
// static render cannot reach.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const src = readFileSync(join(__dirname, 'ToolApprovalPrompt.tsx'), 'utf8');

describe('ToolApprovalPrompt shows the server’s sentences for a schedule card', () => {
  it('reads card_text off the approval request', () => {
    expect(src).toMatch(/d\.card_text/);
  });

  it('draws it in place of the JSON preview', () => {
    expect(src).toMatch(/current\.cardText \? \(\s*<div[^>]*data-testid="tool-approval-card-text"/);
  });

  it('offers no "always" buttons on such a card — the tool asks every time anyway', () => {
    expect(src).toMatch(/!approvalOffersRemember\(current\) \|\| current\.cardText \? null/);
  });
});
