import React, { useRef, useState } from 'react';
import { useSessionStore } from '../stores/sessionStore';
import { Dropdown, DropdownItem, DropdownSection, useDismiss } from './dropdown';
import type { SessionAgent } from '../../main/types';
import { cn } from '../utils/cn';
import './SessionAgentPicker.css';

const AGENT_OPTIONS: { value: SessionAgent; label: string }[] = [
  { value: 'opencode', label: 'OpenCode' },
  { value: 'copilot', label: 'Copilot CLI' },
];

export default function SessionAgentPicker({ disabled = false }: { disabled?: boolean }): React.ReactElement {
  const agent = useSessionStore((state) => state.newSessionAgent);
  const setAgent = useSessionStore((state) => state.setNewSessionAgent);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, open, () => setOpen(false));
  return (
    <div className="session-agent-picker" ref={ref}>
      <button className="btn session-agent-picker__trigger" disabled={disabled}
        title="Agent for new sessions. Each DAD session stays bound to its original conversation."
        aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <span className="session-agent-picker__label">
          {AGENT_OPTIONS.map((option) => (
            <span key={option.value} className={cn('session-agent-picker__option', option.value !== agent && 'session-agent-picker__option--sizer')}
              aria-hidden={option.value !== agent}>{option.label}</span>
          ))}
        </span>
        <span>▾</span>
      </button>
      {open && <Dropdown className="session-agent-picker__menu"><DropdownSection label="AGENT HARNESS">
        {AGENT_OPTIONS.map((option) => <DropdownItem key={option.value} check={option.value === agent ? '✓' : ''}
          onClick={() => { setAgent(option.value); setOpen(false); }}>{option.label}</DropdownItem>)}
      </DropdownSection></Dropdown>}
    </div>
  );
}
