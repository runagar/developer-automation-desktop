import React from 'react';
import './CollapsibleSection.css';

interface Props {
  label: string;
  count: number;
  open: boolean;
  onToggle: () => void;
  /** Rendered beside the toggle, so it works whether the section is open or collapsed. */
  action?: React.ReactNode;
  children: React.ReactNode;
}

export default function CollapsibleSection({ label, count, open, onToggle, action, children }: Props): React.ReactElement {
  return (
    <div className="collapsible-section">
      <div className="collapsible-section__header">
        <button className="collapsible-section__toggle" onClick={onToggle}>
          <span className="collapsible-section__caret">{open ? '▾' : '▸'}</span>
          {label} ({count})
        </button>
        {action}
      </div>
      {open && children}
    </div>
  );
}
