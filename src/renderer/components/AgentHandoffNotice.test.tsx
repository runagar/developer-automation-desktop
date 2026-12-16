import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AgentHandoffNotice from './AgentHandoffNotice';
import type { PrRef } from '../../main/types';
import type { StagedPrReference } from '../stores/agentHandoffStore';

const state = vi.hoisted(() => ({
  staged: {} as Record<string, StagedPrReference[]>,
  request: null as { sessionId: string; ref?: PrRef; intent?: 'automatic' | 'explicit' } | null,
}));

vi.mock('../stores/agentHandoffStore', () => ({
  useAgentHandoffStore: (selector: (value: typeof state) => unknown) => selector(state),
}));

const ref = { owner: 'Nykredit', repo: 'rs-consent', number: 361 };

beforeEach(() => {
  state.staged = { session: [{ id: 1, ref, error: null, busy: false }] };
  state.request = null;
});

describe('staged PR notice', () => {
  it('does not resize the terminal by displaying the automatic reference while preparing it', () => {
    // Given
    state.request = { sessionId: 'session', ref, intent: 'automatic' };
    // When
    const markup = renderToStaticMarkup(<AgentHandoffNotice sessionId="session" onFocusTerminal={vi.fn()} />);
    // Then
    expect(markup).toBe('');
  });

  it('keeps already-staged references visible while another reference is prepared automatically', () => {
    // Given
    state.staged.session.push({ id: 2, ref: { ...ref, number: 362 }, error: null, busy: false });
    state.request = { sessionId: 'session', ref, intent: 'automatic' };
    // When
    const markup = renderToStaticMarkup(<AgentHandoffNotice sessionId="session" onFocusTerminal={vi.fn()} />);
    // Then
    expect(markup).not.toContain('rs-consent#361');
    expect(markup).toContain('rs-consent#362');
  });

  it.each([undefined, 'explicit'] as const)('shows the reference for an explicit-only request with intent %s', (intent) => {
    // Given
    state.request = { sessionId: 'session', ref, intent };
    // When
    const markup = renderToStaticMarkup(<AgentHandoffNotice sessionId="session" onFocusTerminal={vi.fn()} />);
    // Then
    expect(markup).toContain('rs-consent#361');
    expect(markup).toContain('Paste PR reference');
  });

  it('shows the reference and reason when automatic preparation is blocked', () => {
    // Given
    state.staged.session[0].error = 'The agent is busy';
    // When
    const markup = renderToStaticMarkup(<AgentHandoffNotice sessionId="session" onFocusTerminal={vi.fn()} />);
    // Then
    expect(markup).toContain('rs-consent#361');
    expect(markup).toContain('The agent is busy');
    expect(markup).toContain('Paste PR reference');
  });
});
