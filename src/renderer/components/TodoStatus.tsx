import React, { useState } from 'react';
import { TODO_STATUS_MAX } from '../../main/types';
import { focusOwningPanel } from '../dashboard/usePanelFocus';
import './TodoStatus.css';

interface Props {
  value: string;
  /** False while the click belongs to a drag. */
  canStartEdit: () => boolean;
  onCommit: (value: string) => void;
}

export default function TodoStatus({ value, canStartEdit, onCommit }: Props): React.ReactElement {
  const [draft, setDraft] = useState<string | null>(null);

  if (draft === null) {
    return (
      <div className="todo-status" onClick={() => { if (canStartEdit()) setDraft(value); }}>
        {value}
      </div>
    );
  }

  // Blur is the only commit path; Enter and Escape hand focus back to the
  // panel, which blurs, so a commit can never run twice.
  return (
    <input
      className="todo-status__input"
      value={draft}
      maxLength={TODO_STATUS_MAX}
      autoFocus
      spellCheck={false}
      onFocus={(e) => e.target.select()}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        if (draft !== value) onCommit(draft);
        setDraft(null);
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== 'Escape') return;
        e.preventDefault();
        focusOwningPanel(e.currentTarget);
      }}
    />
  );
}
