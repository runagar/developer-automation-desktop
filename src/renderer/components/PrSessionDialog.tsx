import React, { useEffect, useRef, useState } from 'react';
import { formatRef } from '../../main/githubPrLists';
import { useAgentHandoffStore } from '../stores/agentHandoffStore';
import { useSessionStore } from '../stores/sessionStore';
import { useSessionPrStore } from '../stores/sessionPrStore';
import { useWorkspaceStore } from '../stores/workspaceStore';
import { groupSessionTargets, matchingWorkspaces } from '../utils/prSessionTargets';
import { useEscape } from '../hooks/useEscape';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { useTopLayer } from './dropdown';
import WorkspacePicker from './WorkspacePicker';
import SessionAgentPicker from './SessionAgentPicker';
import StateIndicator from './StateIndicator';
import './PrSessionDialog.css';

const EMPTY_IDS: string[] = [];

export default function PrSessionDialog(): React.ReactElement | null {
  const picker = useAgentHandoffStore((state) => state.picker);
  const busy = useAgentHandoffStore((state) => state.pickerBusy);
  const error = useAgentHandoffStore((state) => state.pickerError);
  const sessions = useSessionStore((state) => state.sessions);
  const agent = useSessionStore((state) => state.newSessionAgent);
  const groups = useWorkspaceStore((state) => state.groups);
  const linked = useSessionPrStore((state) => picker ? state.byPr[picker.pr.id] ?? EMPTY_IDS : EMPTY_IDS);
  const matches = picker ? matchingWorkspaces(picker.pr, groups) : [];
  const [workspaceKey, setWorkspaceKey] = useState<string | null>(() => matches.length === 1 ? matches[0].key : null);
  const singleMatchKey = matches.length === 1 ? matches[0].key : null;
  useEffect(() => {
    if (workspaceKey === null && singleMatchKey !== null) setWorkspaceKey(singleMatchKey);
  }, [workspaceKey, singleMatchKey]);
  const [query, setQuery] = useState('');
  const workspace = groups.flatMap((group) => group.workspaces).find((candidate) => candidate.key === workspaceKey) ?? null;
  const overlayRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const close = useAgentHandoffStore((state) => state.closePicker);
  useTopLayer(overlayRef, { anchorToParent: false });
  useEscape(true, close);
  useDialogFocus(dialogRef, () => !useAgentHandoffStore.getState().request && !useAgentHandoffStore.getState().pendingOpen);
  if (!picker) return null;
  const sections = groupSessionTargets(sessions, groups, picker.pr, linked, query);
  return (
    <div ref={overlayRef} className="dialog-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
      <div ref={dialogRef} className="picker-dialog pr-session-dialog" role="dialog" aria-modal="true"
        aria-label={picker.mode === 'notify' ? 'Notify agent' : 'Link to session'} data-focus-trap="">
        <div className="picker-dialog__title-bar">{picker.mode === 'notify' ? 'NOTIFY AGENT' : 'LINK TO SESSION'} — {formatRef(picker.pr)}</div>
        <div className="picker-dialog__notice">{picker.pr.title}</div>
        <input className="pr-session-dialog__search" placeholder="Search all sessions…" aria-label="Search all sessions"
          autoFocus value={query} onChange={(event) => setQuery(event.target.value)} />
        {error && <div className="panel-error" role="alert">{error}</div>}
        <div className="picker-dialog__list">
          {sections.length === 0 && <div className="picker-dialog__notice">No matching sessions</div>}
          {sections.map((section) => <React.Fragment key={section.label}>
            <div className="picker-dialog__notice">{section.label}</div>
            {section.sessions.map((session) => <button key={session.id} className="picker-dialog__row" disabled={busy}
              title={`${session.workingDir}${session.archived || session.dead ? '\nNotify will ask before restoring/reviving this session.' : ''}`}
              onClick={() => void useAgentHandoffStore.getState().chooseSession(session.id)}>
              <StateIndicator state={session.archived ? session.warm ? 'warm' : 'cold' : session.dead ? 'dead' : session.state} />
              <span className="picker-dialog__name">{session.name}</span>
              <span className="picker-dialog__meta">{session.agent === 'opencode' ? 'OpenCode' : 'Copilot'} [{session.project ?? 'No workspace'}]</span>
              {session.archived && <span className="state-chip state-chip--neutral">ARCHIVED</span>}
            </button>)}
          </React.Fragment>)}
        </div>
        <div className="picker-dialog__controls">
          <span className="picker-dialog__label">NEW SESSION IN</span>
          <WorkspacePicker groups={groups} selected={workspace} disabled={busy || !!picker.createdSessionId}
            placeholder={groups.some((group) => group.workspaces.length) ? 'Choose workspace…' : 'No workspaces registered'}
            onSelect={(next) => setWorkspaceKey(next.key)} />
          <SessionAgentPicker disabled={busy || !!picker.createdSessionId} />
          <button className="btn btn--primary" disabled={busy || !workspace}
            onClick={() => { if (workspace) void useAgentHandoffStore.getState().createAndChoose(workspace); }}>
            {busy ? 'WORKING…' : picker.createdSessionId ? 'RETRY LINK' : '+ NEW SESSION'}
          </button>
        </div>
        {picker.mode === 'notify' && <div className="picker-dialog__notice">
          OpenCode pastes an unsent reference when ready. Copilot opens with an explicit paste button.
          {' '}New session: {agent === 'opencode' ? 'automatic draft preparation' : 'explicit paste only'}.
        </div>}
        <div className="picker-dialog__buttons"><button className="btn" onClick={close}>CANCEL</button></div>
      </div>
    </div>
  );
}
