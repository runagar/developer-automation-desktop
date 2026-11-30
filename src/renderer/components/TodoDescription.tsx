import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Annotation, Compartment, EditorState, Extension, Prec } from '@codemirror/state';
import { EditorView, keymap, placeholder } from '@codemirror/view';
import { markdownEditorExtensions } from '../utils/markdownEditor';
import { renderedInlineLinks } from '../utils/inlineLinks';
import { linkPaste } from '../utils/linkPaste';
import { focusOwningPanel } from '../dashboard/usePanelFocus';
import { cn } from '../utils/cn';
import './TodoDescription.css';

const MAX_LINES = 4;
const SAVE_DELAY_MS = 500;

// Read-only also shows `[text|address]` as its linked text; editing shows the syntax.
const READ_ONLY: Extension = [EditorView.editable.of(false), EditorState.readOnly.of(true), renderedInlineLinks];
const EDITABLE: Extension = [];

/** Marks a document replaced from the store, so it is not saved straight back. */
const fromStore = Annotation.define<boolean>();

interface Props {
  description: string;
  /** Open in edit mode, focused, as soon as it renders (a new task). */
  autoEdit: boolean;
  /** Must be stable: it is an effect dependency. */
  onAutoEditDone: () => void;
  /** False while the click belongs to a drag. */
  canStartEdit: () => boolean;
  onSave: (description: string) => void;
}

interface Clamp {
  /** Height of `MAX_LINES` lines, in px; 0 until measured. */
  limit: number;
  /** The text is taller than the limit. */
  clipped: boolean;
}

/**
 * A task description: always the Notes markdown editor, read-only until
 * clicked. Clamped to four lines unless hovered or being edited.
 */
export default function TodoDescription({
  description, autoEdit, onAutoEditDone, canStartEdit, onSave,
}: Props): React.ReactElement {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const editable = useMemo(() => new Compartment(), []);
  const [editing, setEditing] = useState(false);
  const editingRef = useRef(false);
  const [hovered, setHovered] = useState(false);
  const [clamp, setClamp] = useState<Clamp>({ limit: 0, clipped: false });
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savedRef = useRef(description);
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;

  const flush = useCallback(() => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const view = viewRef.current;
    if (!view) return;
    const text = view.state.doc.toString();
    if (text === savedRef.current) return;
    savedRef.current = text;
    onSaveRef.current(text);
  }, []);

  const scheduleSave = useCallback(() => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(flush, SAVE_DELAY_MS);
  }, [flush]);

  const measure = useCallback(() => {
    const view = viewRef.current;
    if (!view) return;
    const style = getComputedStyle(view.contentDOM);
    const padding = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
    const limit = Math.ceil(view.defaultLineHeight * MAX_LINES + padding);
    const clipped = view.contentDOM.offsetHeight > limit + 1;
    setClamp((c) => (c.limit === limit && c.clipped === clipped ? c : { limit, clipped }));
  }, []);

  const finish = useCallback(() => {
    const view = viewRef.current;
    if (!view || !editingRef.current) return;
    editingRef.current = false;
    flush();
    view.dispatch({ effects: editable.reconfigure(READ_ONLY), selection: { anchor: 0 } });
    setEditing(false);
  }, [editable, flush]);

  const startEdit = useCallback((at: { x: number; y: number } | null) => {
    const view = viewRef.current;
    if (!view || editingRef.current) return;
    const pos = (at && view.posAtCoords(at)) ?? view.state.doc.length;
    editingRef.current = true;
    setEditing(true);
    view.dispatch({ effects: editable.reconfigure(EDITABLE), selection: { anchor: pos } });
    view.focus();
  }, [editable]);

  const finishRef = useRef(finish);
  finishRef.current = finish;

  useEffect(() => {
    const view = new EditorView({
      parent: hostRef.current!,
      state: EditorState.create({
        doc: savedRef.current,
        extensions: [
          ...markdownEditorExtensions(),
          editable.of(READ_ONLY),
          placeholder('Click to add a description'),
          linkPaste(),
          // Escape leaves edit mode by handing focus back to the panel; the
          // blur below is the single path that confirms the edit.
          Prec.highest(keymap.of([
            { key: 'Escape', run: (v) => { focusOwningPanel(v.dom); return true; } },
          ])),
          EditorView.updateListener.of((update) => {
            if (update.docChanged && !update.transactions.some((tr) => tr.annotation(fromStore))) {
              scheduleSave();
            }
            if (update.focusChanged && !update.view.hasFocus) finishRef.current();
            if (update.geometryChanged) requestAnimationFrame(measure);
          }),
        ],
      }),
    });
    viewRef.current = view;
    requestAnimationFrame(measure);
    return () => {
      flush();
      view.destroy();
      viewRef.current = null;
    };
  }, [editable, flush, measure, scheduleSave]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || editingRef.current) return;
    const current = view.state.doc.toString();
    if (current === description) return;
    savedRef.current = description;
    view.dispatch({
      changes: { from: 0, to: current.length, insert: description },
      annotations: fromStore.of(true),
    });
  }, [description]);

  useEffect(() => {
    if (!autoEdit) return;
    startEdit(null);
    hostRef.current?.scrollIntoView({ block: 'nearest' });
    onAutoEditDone();
  }, [autoEdit, startEdit, onAutoEditDone]);

  const expanded = editing || hovered;

  return (
    <div
      className={cn('todo-description md-editor', !editing && 'todo-description--display')}
      style={expanded || !clamp.limit ? undefined : { maxHeight: clamp.limit }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onClick={(e) => {
        if (editing || !canStartEdit()) return;
        startEdit({ x: e.clientX, y: e.clientY });
      }}
    >
      <div ref={hostRef} />
      {clamp.clipped && !expanded && <span className="todo-description__more">…</span>}
    </div>
  );
}
