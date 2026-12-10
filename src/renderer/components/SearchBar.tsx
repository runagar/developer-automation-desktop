import React, { useEffect, useRef } from 'react';
import { ChevronDown, ChevronUp, X } from 'lucide-react';

interface Props {
  label: string;
  placeholder: string;
  query: string;
  count: number;
  currentMatch: number;
  focusRequest: number;
  onQueryChange: (query: string) => void;
  onMove: (direction: number) => void;
  onClose: () => void;
}

export default function SearchBar({
  label, placeholder, query, count, currentMatch, focusRequest, onQueryChange, onMove, onClose,
}: Props): React.ReactElement {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusRequest]);

  return (
    <div
      className="search-bar"
      role="search"
      aria-label={`Search ${label}`}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
    >
      <input
        ref={inputRef}
        className="search-bar__input"
        aria-label={`Find in ${label}`}
        placeholder={placeholder}
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter') return;
          event.preventDefault();
          event.stopPropagation();
          onMove(event.shiftKey ? -1 : 1);
        }}
      />
      <span className="search-bar__count" role="status">
        {count ? `${currentMatch + 1}/${count}` : '0/0'}
      </span>
      <button className="btn btn--micro" title="Previous match (Shift+Enter)" disabled={!count} onClick={() => onMove(-1)}>
        <ChevronUp size={14} />
      </button>
      <button className="btn btn--micro" title="Next match (Enter)" disabled={!count} onClick={() => onMove(1)}>
        <ChevronDown size={14} />
      </button>
      <button className="btn btn--micro" title="Close search (Escape)" onClick={onClose}>
        <X size={14} />
      </button>
    </div>
  );
}
