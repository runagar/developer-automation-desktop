import React from 'react';
import { useSessionPrStore } from '../stores/sessionPrStore';
import PrSessionLink from './PrSessionLink';
import './PrSessionLinks.css';

export default function PrSessionLinks({ prId }: { prId: string }): React.ReactElement | null {
  const ids = useSessionPrStore((state) => state.byPr[prId]);
  if (!ids?.length) return null;
  return <div className="pr-session-links">
    <span className="pr-session-links__label">SESSIONS</span>
    {ids.map((id) => <PrSessionLink key={id} sessionId={id} />)}
  </div>;
}
