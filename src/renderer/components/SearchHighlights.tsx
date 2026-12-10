import React from 'react';
import { cn } from '../utils/cn';
import { SearchMatch, splitSearchTokens } from '../utils/textSearch';

interface Props {
  text: string;
  matches?: SearchMatch[];
  activeMatch: number;
}

export default function SearchHighlights({ text, matches, activeMatch }: Props): React.ReactElement {
  if (!matches?.length) return <>{text}</>;
  return (
    <>
      {splitSearchTokens([{ text }], matches).map((token, index) => (
        token.matchIndex === null ? <React.Fragment key={index}>{token.text}</React.Fragment> : (
          <mark
            key={index}
            className={cn('search-match', token.matchIndex === activeMatch && 'search-match--active')}
            data-search-match={token.matchIndex}
          >{token.text}</mark>
        )
      ))}
    </>
  );
}
