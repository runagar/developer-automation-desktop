import React, { useEffect, useRef, useState } from 'react';
import { EditorState, Prec } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { parseRef } from '../utils/todoRefs';
import { referencesEditor } from '../utils/todoRefsEditor';
import { linkPaste } from '../utils/linkPaste';
import { focusOwningPanel } from '../dashboard/usePanelFocus';
import { cn } from '../utils/cn';
import './TodoReferences.css';

interface Props {
  refs: string[];
  /** False while the click belongs to a drag. */
  canStartEdit: () => boolean;
  onCommit: (refs: string[]) => void;
}

function sameRefs(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/**
 * External References: chips, each an immutable value. Editing is a small
 * CodeMirror whose finished values are atomic chips (see `referencesEditor`).
 */
export default function TodoReferences({ refs, canStartEdit, onCommit }: Props): React.ReactElement {
  const [editing, setEditing] = useState(false);
  const hostRef = useRef<HTMLDivElement>(null);
  const refsRef = useRef(refs);
  refsRef.current = refs;
  const onCommitRef = useRef(onCommit);
  onCommitRef.current = onCommit;

  useEffect(() => {
    if (!editing || !hostRef.current) return;
    const editor = referencesEditor(refsRef.current);
    let done = false;
    const commit = (state: EditorState): void => {
      if (done) return;
      done = true;
      const next = editor.read(state);
      if (!sameRefs(next, refsRef.current)) onCommitRef.current(next);
    };
    // Blur is the single commit path; Enter and Escape hand focus back to the panel.
    const leave = (view: EditorView): boolean => {
      focusOwningPanel(view.dom);
      return true;
    };

    const view = new EditorView({
      parent: hostRef.current,
      state: EditorState.create({
        doc: editor.doc,
        selection: { anchor: editor.doc.length },
        extensions: [
          editor.extension,
          Prec.highest(keymap.of([
            { key: 'Enter', run: leave },
            { key: 'Escape', run: leave },
          ])),
          keymap.of([...defaultKeymap, ...historyKeymap]),
          history(),
          linkPaste(),
          EditorView.lineWrapping,
          EditorView.theme({
            '&': { fontSize: '13px' },
            '&.cm-focused': { outline: 'none' },
            '.cm-scroller': { fontFamily: 'var(--font)', lineHeight: '1.6' },
            '.cm-content': { color: 'var(--c-bright)', caretColor: 'var(--c-bright)' },
            '.cm-cursor': { borderLeftColor: 'var(--c-bright)' },
          }, { dark: true }),
          EditorView.updateListener.of((update) => {
            if (update.focusChanged && !update.view.hasFocus) {
              commit(update.state);
              setEditing(false);
            }
          }),
        ],
      }),
    });
    view.focus();
    return () => {
      commit(view.state);
      view.destroy();
    };
  }, [editing]);

  if (editing) {
    return <div key="editing" ref={hostRef} className="todo-references todo-references--editing" />;
  }

  return (
    <div key="display" className="todo-references" onClick={() => { if (canStartEdit()) setEditing(true); }}>
      {refs.map((raw, i) => {
        const { label, href } = parseRef(raw);
        const className = cn(
          'state-chip state-chip--neutral todo-references__chip',
          href && 'todo-references__chip--link',
        );
        return href ? (
          <a
            key={i}
            className={className}
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            title={raw}
            onClick={(e) => e.stopPropagation()}
          >
            {label}
          </a>
        ) : (
          <span key={i} className={className} title={raw}>{label}</span>
        );
      })}
    </div>
  );
}
