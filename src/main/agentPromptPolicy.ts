import type { PrPasteRequest, PrRef, SessionAgent, SessionState } from './types';
import type { AgentPromptSnapshot } from './tmux';
import { ANSI_RE } from './tmux';
import { REPO_NAME, formatRef } from './githubPrLists';

export function parsePrPasteRequest(value: unknown): PrPasteRequest | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Partial<PrPasteRequest>;
  const ref = raw.ref;
  if (typeof raw.sessionId !== 'string' || !raw.sessionId || raw.sessionId.length > 256 ||
      typeof raw.panelId !== 'string' || !raw.panelId || raw.panelId.length > 256 ||
      (raw.intent !== 'automatic' && raw.intent !== 'explicit') || !ref ||
      typeof ref.owner !== 'string' || !REPO_NAME.test(ref.owner) ||
      typeof ref.repo !== 'string' || !REPO_NAME.test(ref.repo) ||
      !Number.isSafeInteger(ref.number) || ref.number <= 0) return null;
  return {
    sessionId: raw.sessionId, panelId: raw.panelId, intent: raw.intent,
    ref: { owner: ref.owner, repo: ref.repo, number: ref.number },
  };
}

export function prPasteText(ref: PrRef): string {
  return `\x1b[200~${formatRef(ref)} \x1b[201~`;
}

export function promptPasteBlocker(
  agent: SessionAgent,
  intent: PrPasteRequest['intent'],
  state: SessionState | null,
  snapshot: AgentPromptSnapshot,
): string | null {
  if (agent === 'copilot' && intent !== 'explicit') return 'Copilot requires an explicit paste action.';
  const manualRunning = intent === 'explicit' && state === 'running';
  if (state === 'awaiting') return 'The agent is awaiting user input. Answer or dismiss the question or permission request before pasting.';
  if (state === 'suspended') return 'The agent is suspended. Resume it before pasting.';
  if (state === 'running' && !manualRunning) return 'The agent is running. Choose Paste PR reference to insert it manually without sending it.';
  if (agent === 'opencode' && state !== 'idle' && !manualRunning) return 'Could not verify the OpenCode execution state.';
  if (snapshot.dead || snapshot.inMode || !snapshot.alternate || !snapshot.active ||
      !snapshot.cursorVisible) return 'Focus the normal agent prompt, then choose Paste PR reference.';
  if (agent === 'opencode' ? !/opencode/i.test(snapshot.command) : !/^(?:node|copilot|MainThread)$/.test(snapshot.command)) {
    return 'The terminal is not displaying the expected agent.';
  }
  const lines = snapshot.content.replace(ANSI_RE, '').split('\n');
  let bottom = lines.length - 1;
  while (bottom >= 0 && !/^\s*╹▀{10,}\s*$/.test(lines[bottom])) bottom--;
  if (bottom < 0 || bottom < lines.length - 5) return 'The agent prompt input could not be identified.';
  const footer = lines.slice(bottom + 1).join(' ');
  let first = bottom - 1;
  while (first >= 0 && /^\s*┃/.test(lines[first])) first--;
  first++;
  const last = agent === 'opencode' ? bottom - 3 : bottom - 1;
  const inputStart = agent === 'opencode' ? first + 1 : first;
  const cursorLine = lines[snapshot.cursorY] ?? '';
  const border = cursorLine.indexOf('┃');
  const recognizable = agent === 'opencode'
    ? (/ctrl\+p commands/.test(footer) || manualRunning) && /^\s*┃\s+\S.* · .+/.test(lines[bottom - 1] ?? '')
    : (/(?:Interactive|Plan|Autopilot) · .+(?: · @ .+ · # issues| · \/ commands)/.test(footer) || manualRunning) && /^\s*╻▄{10,}\s*$/.test(lines[first - 1] ?? '');
  if (!recognizable || snapshot.cursorY < inputStart || snapshot.cursorY > last ||
      border < 0 || snapshot.cursorX < border + 2) return 'Focus the agent prompt rather than a menu, search field, or dialog.';
  return null;
}
