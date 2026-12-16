import React from 'react';
import { formatRef } from '../../main/githubPrLists';
import { useAgentHandoffStore } from '../stores/agentHandoffStore';
import './AgentHandoffNotice.css';

interface Props {
  sessionId: string;
  onFocusTerminal: () => void;
}

export default function AgentHandoffNotice({ sessionId, onFocusTerminal }: Props): React.ReactElement | null {
  const staged = useAgentHandoffStore((state) => state.staged[sessionId]);
  const automaticReference = useAgentHandoffStore((state) => {
    const request = state.request;
    return request?.sessionId === sessionId && request.intent === 'automatic' && request.ref
      ? formatRef(request.ref) : null;
  });
  const visible = staged?.filter((entry) => formatRef(entry.ref) !== automaticReference);
  if (!visible?.length) return null;
  return <div className="agent-handoff-notice" aria-label="Staged PR references">
    {visible.map((entry) => <div key={entry.id} className="agent-handoff-notice__entry">
      <div className="agent-handoff-notice__actions">
        <code className="inline-code">{formatRef(entry.ref)}</code>
        <span className="agent-handoff-notice__status">{entry.busy ? 'PREPARING…' : 'STAGED'}</span>
        <button className="btn btn--micro" disabled={entry.busy} onMouseDown={(event) => event.preventDefault()}
          title="Paste into the normal prompt without sending, even while the agent is running. Questions and permission dialogs still block pasting."
          onClick={() => useAgentHandoffStore.getState().paste(sessionId, entry.ref)}>Paste PR reference</button>
        <button className="btn btn--micro" disabled={entry.busy} onMouseDown={(event) => event.preventDefault()}
          onClick={() => { useAgentHandoffStore.getState().dismiss(sessionId, entry.ref); onFocusTerminal(); }}>Dismiss</button>
      </div>
      {entry.error && <div className="agent-handoff-notice__error" role="alert">{entry.error}</div>}
    </div>)}
  </div>;
}
