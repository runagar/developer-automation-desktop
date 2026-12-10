import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronsDownUp, ChevronsUpDown, ChevronDown, ChevronRight, Copy } from 'lucide-react';
import { cn } from '../utils/cn';
import { usePanelFocus } from '../dashboard/usePanelFocus';
import { ResponseTab, useRestStore } from '../stores/restStore';
import { allExpandableIds, buildRows, classifyBody, topLevelExpandableIds } from '../stores/responseTree';
import { findResponseMatches, revealResponseMatch } from '../utils/responseSearch';
import { findTextMatches } from '../utils/textSearch';
import ResponseTree from './ResponseTree';
import SearchBar from './SearchBar';
import SearchHighlights from './SearchHighlights';
import TabStrip from './TabStrip';
import './RestResponsePane.css';

/**
 * Expanding more rows than this in one click would build tens of thousands of
 * DOM nodes and hang the renderer.
 */
const MAX_EXPAND_ALL_ROWS = 10_000;

/** Shared so a tab with nothing expanded keeps one identity across renders. */
const NO_EXPANSION: Set<string> = new Set();

function statusLabel(tab: ResponseTab): string {
  if (tab.loading) return '…';
  if (!tab.result) return '';
  if (!tab.result.ok) return 'FAILED';
  return `${tab.result.status} ${tab.result.statusText}`.trim();
}

/** REST Response body — one tab per executed call. */
export default function RestResponsePane(): React.ReactElement {
  const rootRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  usePanelFocus(rootRef);

  const responses = useRestStore((s) => s.responses);
  const activeResponseId = useRestStore((s) => s.activeResponseId);
  const setActiveResponse = useRestStore((s) => s.setActiveResponse);
  const closeResponseTab = useRestStore((s) => s.closeResponseTab);
  const followLink = useRestStore((s) => s.followLink);
  const copyLinkToCrafter = useRestStore((s) => s.copyLinkToCrafter);

  // Expansion lives here rather than in ResponseTree: the expand-all control
  // sits in this header, and a parent cannot set a child's state.
  const [expandedByTab, setExpandedByTab] = useState<Record<string, Set<string>>>({});
  const [headersOpen, setHeadersOpen] = useState(false);
  const [expandNotice, setExpandNotice] = useState<string | null>(null);
  const [searchResponseId, setSearchResponseId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [activeMatch, setActiveMatch] = useState(0);
  const [searchRequest, setSearchRequest] = useState(0);
  const [rawSearch, setRawSearch] = useState(false);

  const active = responses.find((r) => r.id === activeResponseId) ?? null;

  const stripTabs = useMemo(
    () => responses.map((r) => ({ id: r.id, name: r.title, title: r.url })),
    [responses]
  );

  const view = useMemo(() => {
    if (!active?.result || !active.result.ok) return null;
    return classifyBody(active.result.body, active.result.headers, active.result.truncated);
  }, [active]);

  const searchable = view?.kind === 'tree' || view?.kind === 'raw';
  const searchOpen = searchable && searchResponseId !== null && searchResponseId === activeResponseId;
  const searchTargetRef = useRef({ searchable, activeResponseId });
  searchTargetRef.current = { searchable, activeResponseId };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!event.ctrlKey || event.altKey || event.key.toLowerCase() !== 'f') return;
      const root = rootRef.current;
      const panel = root?.closest('[data-panel-id]') ?? root;
      const target = searchTargetRef.current;
      if (!root || root.offsetParent === null || !target.searchable || !panel?.contains(document.activeElement)) return;
      event.preventDefault();
      event.stopPropagation();
      setSearchResponseId(target.activeResponseId);
      setSearchRequest((request) => request + 1);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    setSearchResponseId(null);
    setQuery('');
    setActiveMatch(0);
    setRawSearch(false);
  }, [activeResponseId]);

  // A response opens with its top level expanded — the shape of the payload is
  // what anyone reads first — and everything below it collapsed. The default is
  // dropped entirely if it would already blow the render budget, so a wide
  // response cannot hang the renderer before the user has asked for anything.
  const defaultExpanded = useMemo(() => {
    if (view?.kind !== 'tree') return NO_EXPANSION;
    const ids = topLevelExpandableIds(view.data);
    if (ids.length === 0) return NO_EXPANSION;
    const candidate = new Set(ids);
    return buildRows(view.data, candidate).length > MAX_EXPAND_ALL_ROWS
      ? NO_EXPANSION
      : candidate;
  }, [view]);

  const expanded = (activeResponseId && expandedByTab[activeResponseId]) || defaultExpanded;

  const searchableRows = useMemo(
    () => (view?.kind === 'tree' && searchOpen && !rawSearch
      ? buildRows(view.data, new Set(allExpandableIds(view.data))) : []),
    [view, searchOpen, rawSearch]
  );
  const treeSearch = useMemo(
    () => findResponseMatches(searchableRows, searchOpen ? query : ''),
    [searchableRows, searchOpen, query]
  );
  const matchRowId = treeSearch.matches[treeSearch.count ? activeMatch % treeSearch.count : 0]?.rowId;
  const revealed = useMemo(
    () => (view?.kind === 'tree'
      ? revealResponseMatch(view.data, expanded, matchRowId, MAX_EXPAND_ALL_ROWS) : null),
    [view, expanded, matchRowId]
  );
  const rawFallback = searchOpen && (rawSearch || revealed?.tooLarge === true);
  const showRaw = view?.kind === 'raw' || rawFallback;
  const rawMatches = useMemo(
    () => (searchOpen && showRaw ? findTextMatches(active?.result?.body ?? '', query) : []),
    [searchOpen, showRaw, active, query]
  );
  const matchCount = showRaw ? rawMatches.length : treeSearch.count;
  const currentMatch = matchCount && !(revealed?.tooLarge && !rawSearch) ? activeMatch % matchCount : 0;

  useEffect(() => {
    if (!revealed?.tooLarge) return;
    setRawSearch(true);
    setActiveMatch(0);
  }, [revealed?.tooLarge]);

  useEffect(() => {
    if (!searchOpen) return;
    bodyRef.current?.querySelector<HTMLElement>(`[data-search-match="${currentMatch}"]`)
      ?.scrollIntoView({ block: 'center', inline: 'nearest' });
  }, [searchOpen, treeSearch, rawMatches, currentMatch, revealed, showRaw]);

  const closeSearch = (): void => {
    setSearchResponseId(null);
    setRawSearch(false);
    bodyRef.current?.focus({ preventScroll: true });
  };

  const moveMatch = (direction: number): void => {
    if (matchCount) setActiveMatch((currentMatch + direction + matchCount) % matchCount);
  };

  const toggle = useCallback((id: string) => {
    if (!activeResponseId) return;
    setExpandedByTab((prev) => {
      // Falls back to the opening expansion rather than an empty set: without
      // that, the first click on a top-level row would re-add an id that is
      // already expanded by default and the row would refuse to close.
      const current = prev[activeResponseId] ?? defaultExpanded;
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return { ...prev, [activeResponseId]: next };
    });
  }, [activeResponseId, defaultExpanded]);

  const expandAll = useCallback(() => {
    if (!activeResponseId || view?.kind !== 'tree') return;
    setExpandNotice(null);
    const all = allExpandableIds(view.data);
    const fullSize = buildRows(view.data, new Set(all)).length;
    if (fullSize > MAX_EXPAND_ALL_ROWS) {
      setExpandNotice(
        `Expanding everything would show ${fullSize.toLocaleString()} rows — too many to render. `
        + 'Expand sections individually instead.'
      );
      return;
    }
    setExpandedByTab((prev) => ({ ...prev, [activeResponseId]: new Set(all) }));
  }, [activeResponseId, view]);

  const collapseAll = useCallback(() => {
    if (!activeResponseId) return;
    setExpandNotice(null);
    // An explicit empty set, not a delete: the tab must stay collapsed rather
    // than fall back to the opening expansion.
    setExpandedByTab((prev) => ({ ...prev, [activeResponseId]: new Set() }));
  }, [activeResponseId]);

  const handleClose = useCallback((id: string) => {
    closeResponseTab(id);
    // Drop the closed tab's expansion state, or an unbounded history leaves an
    // unbounded map of orphaned sets behind it.
    setExpandedByTab((prev) => {
      if (!(id in prev)) return prev;
      const { [id]: _gone, ...rest } = prev;
      return rest;
    });
  }, [closeResponseTab]);

  const copyBody = useCallback(() => {
    if (active?.result) window.dad.clipboardWrite(active.result.body);
  }, [active]);

  if (responses.length === 0) {
    return (
      <div className="app-empty" ref={rootRef}>
        <div className="app-empty__text">REST RESPONSE</div>
        <div className="app-empty__sub">NO REQUEST SENT YET</div>
      </div>
    );
  }

  const result = active?.result ?? null;
  const failed = result !== null && !result.ok;

  return (
    <div className="rest-response-pane" ref={rootRef}>
      <TabStrip
        tabs={stripTabs}
        activeId={activeResponseId}
        onSelect={setActiveResponse}
        onClose={handleClose}
        closeTitle="Close response"
      />

      {active && (
        <div className="rest-response-pane__bar">
          <span
            className={cn(
              'rest-response-pane__status',
              failed || (result && result.status >= 400)
                ? 'rest-response-pane__status--bad'
                : 'rest-response-pane__status--good',
            )}
          >
            {statusLabel(active)}
          </span>
          <span className="rest-response-pane__method">{active.method}</span>
          <span className="rest-response-pane__url" title={active.url}>{active.url}</span>
          {result && <span className="rest-response-pane__time">{result.durationMs} ms</span>}
          {view?.kind === 'tree' && (
            <>
              <button
                className="btn btn--micro rest-response-pane__action"
                onClick={expandAll}
                title="Expand all"
              >
                <ChevronsUpDown size={12} />
              </button>
              <button
                className="btn btn--micro rest-response-pane__action"
                onClick={collapseAll}
                title="Collapse all"
              >
                <ChevronsDownUp size={12} />
              </button>
            </>
          )}
          {result && (
            <button
              className="btn btn--micro rest-response-pane__action"
              onClick={copyBody}
              title="Copy the response body"
            >
              <Copy size={12} />
            </button>
          )}
        </div>
      )}

      {/*
        * Offered whatever the status was: a link is tried at v=1, and the
        * service may want a different accept-version. Handing the request to
        * the Crafter lets the user set it themselves.
        */}
      {active && active.origin === 'link' && !active.loading && (
        <div className="rest-response-pane__handoff">
          <button
            className="btn btn--micro"
            onClick={() => copyLinkToCrafter(active.id)}
            title="Load this link into the REST Crafter, where you can set the accept-version"
          >
            COPY TO CRAFTER
          </button>
        </div>
      )}

      {active?.loading && (
        <div className="rest-response-pane__notice">Waiting for a response…</div>
      )}

      {failed && <div className="rest-response-pane__error">{result?.error}</div>}

      {result && result.headers.length > 0 && (
        <div className="rest-response-pane__headers">
          <button
            className="rest-response-pane__headers-toggle"
            onClick={() => setHeadersOpen((v) => !v)}
          >
            {headersOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
            <span>RESPONSE HEADERS</span>
            <span className="rest-response-pane__count">{result.headers.length}</span>
          </button>
          {headersOpen && (
            <div className="rest-response-pane__headers-body">
              {result.headers.map(([name, value], i) => (
                <div className="rest-response-pane__header-row" key={`${name}-${i}`}>
                  <span className="rest-response-pane__key">{name}:</span>
                  <span className="rest-response-pane__value">{value}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {result?.truncated && (
        <div className="rest-response-pane__notice">
          Response truncated — only the first 5 MB was received.
        </div>
      )}

      {expandNotice && <div className="rest-response-pane__notice">{expandNotice}</div>}

      {view?.kind === 'raw' && view.notice && (
        <div className="rest-response-pane__notice">{view.notice}</div>
      )}

      {rawFallback && (
        <div className="rest-response-pane__notice">
          Revealing this match would exceed the tree row limit — searching raw text instead.
          {' '}Close search to return to the tree.
        </div>
      )}

      {searchOpen && (
        <div className="rest-response-pane__search">
          <SearchBar
            label="response body"
            placeholder="Find in response..."
            query={query}
            count={matchCount}
            currentMatch={currentMatch}
            focusRequest={searchRequest}
            onQueryChange={(value) => { setQuery(value); setActiveMatch(0); }}
            onMove={moveMatch}
            onClose={closeSearch}
          />
        </div>
      )}

      <div className="rest-response-pane__body" ref={bodyRef} tabIndex={0}>
        {view?.kind === 'tree' && !showRaw && revealed && (
          <ResponseTree
            rows={revealed.rows}
            expanded={revealed.expanded}
            onToggle={toggle}
            onFollowLink={(url) => { void followLink(url); }}
            search={treeSearch}
            activeMatch={currentMatch}
          />
        )}
        {showRaw && (
          <pre className="rest-response-pane__raw">
            <SearchHighlights text={result?.body ?? ''} matches={rawMatches} activeMatch={currentMatch} />
          </pre>
        )}
        {view?.kind === 'binary' && (
          <div className="rest-response-pane__placeholder">
            {view.contentType} — {view.bytes.toLocaleString()} bytes, not displayed.
          </div>
        )}
        {view?.kind === 'empty' && (
          <div className="rest-response-pane__placeholder">No content.</div>
        )}
      </div>
    </div>
  );
}
