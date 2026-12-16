import React, { useEffect, useRef, useCallback, useState } from 'react';
import { PanelInstance } from '../dashboard/layout';
import { useSessionStore } from '../stores/sessionStore';
import { useJiraStore } from '../stores/jiraStore';
import { PanelInstanceWrapper } from './PanelInstanceWrapper';
import TerminalPane, { TerminalPaneHandle } from './TerminalPane';
import { createOsc52Handler } from '../utils/osc52';
import { Session } from '../../main/types';
import { useAgentHandoffStore } from '../stores/agentHandoffStore';
import AgentHandoffNotice from './AgentHandoffNotice';

interface Props {
  instance: PanelInstance;
  openDropdownWithKeyboardRef: React.MutableRefObject<() => void>;
}

/**
 * Renders a single TerminalPane for a panel instance's currentSessionId.
 * Handles PTY attach/detach lifecycle per panel instance.
 */
export default function TerminalPanelInstance({
  instance,
  openDropdownWithKeyboardRef,
}: Props): React.ReactElement {
  const attachGen = useSessionStore((s) => s.attachGen);
  const termRef = useRef<TerminalPaneHandle | null>(null);
  const attachedRef = useRef<string | null>(null);
  const handoffAttachmentRef = useRef<number | null>(null);
  const sessionRef = useRef<Session | null>(null);
  const [attachedKey, setAttachedKey] = useState<string | null>(null);
  const handoff = useAgentHandoffStore((state) => state.request?.panelId === instance.id ? state.request : null);

  // Granular selector for session (same as wrapper uses)
  const session = useSessionStore((s) =>
    s.sessions.find((sess) => sess.id === instance.currentSessionId) ?? null
  );
  sessionRef.current = session;
  const startupPhase = useSessionStore((s) =>
    s.startupPhases.get(instance.currentSessionId ?? '') ?? null
  );

  const gen = session ? (attachGen.get(session.id) ?? 0) : 0;
  const attachKey = `${session?.id ?? ''}:${gen}`;
  const attaching = !!session && !session.dead && !session.archived && attachedKey !== attachKey;

  useEffect(() => {
    if (!handoff || handoff.started || handoff.sessionId !== session?.id || handoff.attachGen !== gen ||
        attachedRef.current !== session.id || attachedKey !== attachKey) return;
    termRef.current?.focus();
    const newAttachment = handoffAttachmentRef.current === handoff.id;
    handoffAttachmentRef.current = null;
    void useAgentHandoffStore.getState().terminalReady(handoff.id, newAttachment);
  }, [handoff, session?.id, gen, attachedKey, attachKey]);

  const handleTerminalInput = useCallback((sessionId: string, data: string) => {
    useJiraStore.getState().handleTerminalInput(sessionId, data);
  }, []);

  const handleResume = useCallback(() => {
    const s = sessionRef.current;
    if (s && s.agent === 'copilot' && s.state === 'suspended') {
      void window.dad.resumeSession(s.id);
    }
  }, []);

  // Attach PTY when session changes or on mount
  useEffect(() => {
    if (!session || session.dead || session.archived) {
      if (attachedRef.current) {
        void window.dad.ptyDetach(instance.id);
        attachedRef.current = null;
      }
      return;
    }

    let cancelled = false;

    const doAttach = async () => {
      await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
      if (cancelled) return;
      const size = termRef.current?.fitAndMeasure();
      try {
        await window.dad.ptyAttach(
          session.id,
          instance.id,
          size?.cols ?? 120,
          size?.rows ?? 36
        );
      } finally {
        if (!cancelled) {
          const request = useAgentHandoffStore.getState().request;
          handoffAttachmentRef.current = request?.panelId === instance.id && request.sessionId === session.id && request.attachGen === gen
            ? request.id : null;
          setAttachedKey(attachKey);
        }
      }
      if (cancelled) return;
      attachedRef.current = session.id;
      const postSize = termRef.current?.fitAndMeasure();
      if (postSize) {
        void window.dad.ptyResizePanel(instance.id, postSize.cols, postSize.rows);
      }
    };

    void doAttach();

    return () => {
      cancelled = true;
      void window.dad.ptyDetach(instance.id);
      attachedRef.current = null;
      handoffAttachmentRef.current = null;
    };
  }, [instance.id, attachKey]);

  // Listen for PTY data for this panel instance
  useEffect(() => {
    const decodeOsc52 = createOsc52Handler((text) => window.dad.clipboardWrite(text));
    const unsub = window.dad.onPtyData((panelInstanceId, sessionId, data) => {
      if (panelInstanceId !== instance.id || sessionId !== sessionRef.current?.id) return;
      termRef.current?.write(decodeOsc52(data));
      handleTerminalInput(sessionId, data);
    });
    return unsub;
  }, [instance.id, session?.id, handleTerminalInput]);

  return (
    <PanelInstanceWrapper
      instance={instance}
      slotKey={attachKey}
      headerExtra={(s) => s.agent === 'copilot' && s.state === 'suspended' ? (
        <button
          className="btn btn--micro terminal-pane__resume-btn"
          onClick={handleResume}
          title="Resume suspended session (Alt+R)"
        >
          ▶ RESUME
        </button>
      ) : null}
    >
      {(s) => (
        <>
        <AgentHandoffNotice sessionId={s.id} onFocusTerminal={() => termRef.current?.focus()} />
        <TerminalPane
          ref={(handle) => { termRef.current = handle; }}
          session={s}
          isActive={true}
          attaching={attaching}
          startupPhase={startupPhase}
          onResume={handleResume}
          openDropdownWithKeyboardRef={openDropdownWithKeyboardRef}
        />
        </>
      )}
    </PanelInstanceWrapper>
  );
}
