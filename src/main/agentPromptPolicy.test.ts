import { describe, expect, it } from 'vitest';
import { parsePrPasteRequest, promptPasteBlocker, prPasteText } from './agentPromptPolicy';
import prompts from './fixtures/agentPrompts.json';
import type { PrPasteRequest, SessionState } from './types';

const request: PrPasteRequest = {
  sessionId: 'session', panelId: 'panel', intent: 'automatic',
  ref: { owner: 'Nykredit', repo: 'rs-consent', number: 361 },
};

describe('PR prompt paste policy', () => {
  it('recognizes the observed OpenCode prompt but not its command-palette cursor', () => {
    // Given
    const palette = { ...prompts.opencode, cursorY: 0 };
    // When
    const ready = promptPasteBlocker('opencode', 'automatic', 'idle', prompts.opencode);
    const blocked = promptPasteBlocker('opencode', 'automatic', 'idle', palette);
    // Then
    expect(ready).toBeNull();
    expect(blocked).not.toBeNull();
  });

  it('allows explicit Copilot input with unknown execution state, but never automatic input', () => {
    // Given
    const snapshot = prompts.copilot;
    // When
    const explicit = promptPasteBlocker('copilot', 'explicit', null, snapshot);
    const automatic = promptPasteBlocker('copilot', 'automatic', 'idle', snapshot);
    // Then
    expect(explicit).toBeNull();
    expect(automatic).toContain('explicit');
  });

  it('recognizes the observed empty Copilot footer without depending on it for idle detection', () => {
    // Given
    const snapshot = { ...prompts.copilot, content: prompts.copilot.content.replace('@ files/sessions · # issues', '/ commands · ? help · tab next tab') };
    // When
    const result = promptPasteBlocker('copilot', 'explicit', null, snapshot);
    // Then
    expect(result).toBeNull();
  });

  it.each<SessionState>(['awaiting', 'suspended'])('refuses the known %s state for either harness, including explicit paste', (state) => {
    // Given
    const intent = 'explicit';
    // When
    const results = [promptPasteBlocker('opencode', intent, state, prompts.opencode), promptPasteBlocker('copilot', intent, state, prompts.copilot)];
    // Then
    expect(results.every(Boolean)).toBe(true);
  });

  it.each(['opencode', 'copilot'] as const)('allows only a direct explicit override for a running %s agent', (agent) => {
    // Given
    const snapshot = prompts[agent];
    // When
    const explicit = promptPasteBlocker(agent, 'explicit', 'running', snapshot);
    const automatic = promptPasteBlocker(agent, 'automatic', 'running', snapshot);
    // Then
    expect(explicit).toBeNull();
    expect(automatic).not.toBeNull();
  });

  it.each(['opencode', 'copilot'] as const)('does not require idle-only footer hints for a manual running %s paste', (agent) => {
    // Given
    const snapshot = { ...prompts[agent], content: prompts[agent].content
      .replace('shift+tab agents  ctrl+p commands', 'esc interrupt')
      .replace('Interactive · Manual Approval · @ files/sessions · # issues', 'Working · esc interrupt') };
    // When
    const result = promptPasteBlocker(agent, 'explicit', 'running', snapshot);
    // Then
    expect(result).toBeNull();
  });

  it.each([
    { inMode: true }, { active: false }, { alternate: false }, { cursorVisible: false },
    { dead: true }, { command: 'zsh' }, { cursorY: 0 }, { content: 'a shell quoting ctrl+p commands' },
  ])('refuses an unsafe input destination: %j', (patch) => {
    // Given
    const snapshot = { ...prompts.opencode, ...patch };
    // When
    const result = promptPasteBlocker('opencode', 'automatic', 'idle', snapshot);
    const manual = promptPasteBlocker('opencode', 'explicit', 'running', snapshot);
    // Then
    expect(result).not.toBeNull();
    expect(manual).not.toBeNull();
  });

  it('does not equate unknown OpenCode execution state to idle', () => {
    // Given
    const snapshot = prompts.opencode;
    // When
    const result = promptPasteBlocker('opencode', 'automatic', null, snapshot);
    const manual = promptPasteBlocker('opencode', 'explicit', null, snapshot);
    // Then
    expect(result).not.toBeNull();
    expect(manual).not.toBeNull();
  });

  it('accepts only a well-formed reference and generates one non-submitting bracketed paste', () => {
    // Given
    const value = { ...request, text: '\rmalicious' };
    // When
    const parsed = parsePrPasteRequest(value);
    const text = parsed && prPasteText(parsed.ref);
    // Then
    expect(parsed).toEqual(request);
    expect(text).toBe('\x1b[200~Nykredit/rs-consent#361 \x1b[201~');
    expect(text).not.toMatch(/[\r\n]/);
  });

  it.each([
    null, {}, { ...request, intent: 'force' }, { ...request, sessionId: '' },
    { ...request, ref: { ...request.ref, owner: 'org\r' } },
    { ...request, ref: { ...request.ref, repo: 'repo\x1b[201~' } },
    { ...request, ref: { ...request.ref, number: 1.5 } },
    { ...request, ref: { ...request.ref, number: Number.MAX_SAFE_INTEGER + 1 } },
  ])('rejects invalid IPC data: %j', (value) => {
    // Given
    const input = value;
    // When
    const parsed = parsePrPasteRequest(input);
    // Then
    expect(parsed).toBeNull();
  });
});
