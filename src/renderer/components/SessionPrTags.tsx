import React from 'react';
import { GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft } from 'lucide-react';
import { PrRef, SessionPr } from '../../main/types';
import { useSessionPrStore } from '../stores/sessionPrStore';
import { cn } from '../utils/cn';
import './SessionPrTags.css';

const ICON_SIZE = 12;

interface Props {
  sessionId: string;
  showSuggestions: boolean;
  onOpen: (ref: PrRef) => void;
  onContextMenu: (pr: SessionPr, x: number, y: number) => void;
}

interface TagProps {
  pr: SessionPr;
  showNumber: boolean;
  onOpen: (ref: PrRef) => void;
  onContextMenu: (pr: SessionPr, x: number, y: number) => void;
}

function StateIcon({ pr }: { pr: SessionPr }): React.ReactElement {
  if (pr.state === 'MERGED') return <GitMerge size={ICON_SIZE} />;
  if (pr.state === 'CLOSED') return <GitPullRequestClosed size={ICON_SIZE} />;
  return pr.isDraft ? <GitPullRequestDraft size={ICON_SIZE} /> : <GitPullRequest size={ICON_SIZE} />;
}

function tooltip(pr: SessionPr): string {
  const heading = `${pr.owner}/${pr.repo} #${pr.number} ${pr.title}`;
  if (pr.status !== 'suggested' || !pr.branch) return heading;
  return `${heading}\nSuggested: branch ${pr.branch} was checked out in this session`;
}

function Tag({ pr, showNumber, onOpen, onContextMenu }: TagProps): React.ReactElement {
  const confirm = useSessionPrStore((s) => s.confirm);
  const dismiss = useSessionPrStore((s) => s.dismiss);
  const suggested = pr.status === 'suggested';

  return (
    <span className="session-pr-tags__item">
      <button
        type="button"
        tabIndex={-1}
        className={cn(
          'state-chip state-chip--neutral state-chip--link session-pr-tags__tag',
          pr.state !== 'OPEN' && 'session-pr-tags__tag--finished',
          suggested && 'session-pr-tags__tag--suggested',
        )}
        title={tooltip(pr)}
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => {
          e.stopPropagation();
          onOpen(pr);
        }}
        onDoubleClick={(e) => e.stopPropagation()}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onContextMenu(pr, e.clientX, e.clientY);
        }}
      >
        <StateIcon pr={pr} />
        {(showNumber || suggested) && (
          <span>{showNumber && `#${pr.number}`}{suggested && '?'}</span>
        )}
      </button>
      {suggested && (
        <span className="session-pr-tags__actions">
          <button
            type="button"
            tabIndex={-1}
            className="btn btn--micro"
            title="Link to this session"
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.stopPropagation();
              void confirm(pr.sessionId, pr.prId);
            }}
            onDoubleClick={(e) => e.stopPropagation()}
          >✓</button>
          <button
            type="button"
            tabIndex={-1}
            className="btn btn--micro btn--danger"
            title="Dismiss suggestion"
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.stopPropagation();
              void dismiss(pr.sessionId, pr.prId);
            }}
            onDoubleClick={(e) => e.stopPropagation()}
          >✕</button>
        </span>
      )}
    </span>
  );
}

export default function SessionPrTags({ sessionId, showSuggestions, onOpen, onContextMenu }: Props): React.ReactElement | null {
  const prs = useSessionPrStore((s) => s.bySession[sessionId]);
  const visible = showSuggestions ? prs : prs?.filter((pr) => pr.status === 'linked');
  if (!visible || visible.length === 0) return null;

  return (
    <div className="session-pr-tags">
      {visible.map((pr) => (
        <Tag
          key={pr.prId}
          pr={pr}
          showNumber={visible.length > 1}
          onOpen={onOpen}
          onContextMenu={onContextMenu}
        />
      ))}
    </div>
  );
}
