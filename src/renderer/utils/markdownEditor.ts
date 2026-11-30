import { Extension } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { markdown } from '@codemirror/lang-markdown';
import { languages } from '@codemirror/language-data';
import { defaultKeymap, indentWithTab, history, historyKeymap } from '@codemirror/commands';
import { syntaxHighlighting, defaultHighlightStyle } from '@codemirror/language';
import { notesWrapping } from './notesWrapping';

/**
 * How markdown looks and edits in DAD: the Notes editor's setup, shared so
 * every markdown field reads exactly like a notes panel. Mount it inside an
 * element with the `md-editor` class, which carries the token colours.
 * Sizing and saving are left to each caller.
 */
export function markdownEditorExtensions(): Extension[] {
  return [
    keymap.of([
      ...defaultKeymap,
      ...historyKeymap,
      indentWithTab,
    ]),
    history(),
    EditorView.lineWrapping,
    notesWrapping,
    markdown({ codeLanguages: languages }),
    syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
    EditorView.theme({
      '&': { fontSize: '13px' },
      '.cm-content': { fontFamily: 'var(--font)', caretColor: 'var(--c-bright)' },
      '.cm-cursor': { borderLeftColor: 'var(--c-bright)' },
      '&.cm-focused .cm-selectionBackground, .cm-selectionBackground': { backgroundColor: 'rgba(0, 255, 0, 0.2)' },
      '.cm-gutters': { display: 'none' },
      '.cm-scroller': { overflow: 'auto' },
    }, { dark: true }),
    EditorView.baseTheme({
      '&.cm-editor': { backgroundColor: 'transparent' },
      '.cm-content': { color: 'var(--c-bright)' },
    }),
  ];
}
