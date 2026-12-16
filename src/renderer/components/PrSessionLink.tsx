import React from 'react';
import { useSessionStore } from '../stores/sessionStore';
import { useAgentHandoffStore } from '../stores/agentHandoffStore';
import StateIndicator from './StateIndicator';

export default function PrSessionLink({ sessionId }: { sessionId: string }): React.ReactElement | null {
  const session = useSessionStore((state) => state.sessions.find((candidate) => candidate.id === sessionId));
  if (!session) return null;
  return (
    <button className="state-chip state-chip--neutral state-chip--link"
      title={`${session.agent === 'opencode' ? 'OpenCode' : 'Copilot'} · ${session.project ?? 'No workspace'}\n${session.workingDir}${session.archived ? '\nArchived — restore confirmation required' : session.dead ? '\nDead — revive confirmation required' : ''}`}
      onClick={() => useAgentHandoffStore.getState().openSession(sessionId)}>
      <StateIndicator state={session.archived ? session.warm ? 'warm' : 'cold' : session.dead ? 'dead' : session.state} />
      {' '}{session.name}
    </button>
  );
}
