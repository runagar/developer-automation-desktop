import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { referencesEditor } from './todoRefsEditor';

function setup(refs: string[]): { state: EditorState; read: (s: EditorState) => string[] } {
  const editor = referencesEditor(refs);
  const state = EditorState.create({ doc: editor.doc, extensions: editor.extension });
  return { state, read: editor.read };
}

function type(state: EditorState, text: string, at = state.doc.length): EditorState {
  return state.update({ changes: { from: at, insert: text } }).state;
}

describe('referencesEditor', () => {
  it('reads the stored values back unchanged', () => {
    // Given
    const { state, read } = setup(['a', '[b, c|https://x.y]', 'PROJ-1']);

    // When
    const values = read(state);

    // Then
    expect(values).toEqual(['a', '[b, c|https://x.y]', 'PROJ-1']);
  });

  it('adds what is typed after the last value, finished or not', () => {
    // Given
    const { state, read } = setup(['a']);

    // When
    const typed = type(type(state, 'b, '), 'c');

    // Then
    expect(read(typed)).toEqual(['a', 'b', 'c']);
  });

  it('keeps a value typed between two others in place', () => {
    // Given
    const { state, read } = setup(['a', 'c']);

    // When
    const typed = type(state, 'b, ', 'a, '.length);

    // Then
    expect(read(typed)).toEqual(['a', 'b', 'c']);
  });

  it('never re-splits a stored value, even one with an unclosed bracket', () => {
    // Given
    const { state, read } = setup(['[half', 'next']);

    // When
    const typed = type(state, 'more');

    // Then
    expect(read(typed)).toEqual(['[half', 'next', 'more']);
  });

  it('drops a value whose whole range was deleted', () => {
    // Given
    const { state, read } = setup(['a', 'b']);

    // When
    const deleted = state.update({ changes: { from: 0, to: 'a, '.length } }).state;

    // Then
    expect(read(deleted)).toEqual(['b']);
  });

  it('does not split a link being typed at the comma inside its brackets', () => {
    // Given
    const { state, read } = setup([]);

    // When
    const typed = type(state, '[one, two|https://x.y], ');

    // Then
    expect(read(typed)).toEqual(['[one, two|https://x.y]']);
  });
});
