import { EditorState, Extension, Range, StateField } from '@codemirror/state';
import { Decoration, DecorationSet, EditorView, WidgetType } from '@codemirror/view';
import { cn } from './cn';
import { normalizeRefs, parseRef, refSegments } from './todoRefs';

class RefChipWidget extends WidgetType {
  constructor(readonly value: string) {
    super();
  }

  eq(other: RefChipWidget): boolean {
    return other.value === this.value;
  }

  toDOM(): HTMLElement {
    const { label, href } = parseRef(this.value);
    const chip = document.createElement('span');
    chip.className = cn('state-chip state-chip--neutral todo-references__chip', href && 'todo-references__chip--link');
    chip.textContent = label;
    chip.title = this.value;
    if (href) {
      // Keeps the caret where it is; the click itself opens the link.
      chip.addEventListener('mousedown', (e) => e.preventDefault());
      chip.addEventListener('click', () => { window.open(href, '_blank'); });
    }
    return chip;
  }

  /** Link chips handle their own clicks; plain ones let the editor place the caret. */
  ignoreEvent(): boolean {
    return parseRef(this.value).href !== null;
  }
}

function chip(value: string, from: number, to: number): Range<Decoration> {
  return Decoration.replace({ widget: new RefChipWidget(value) }).range(from, to);
}

/** Calls `visit` for each stretch of text no chip covers. */
function eachTyped(chips: DecorationSet, length: number, visit: (from: number, to: number) => void): void {
  let pos = 0;
  chips.between(0, length, (from, to) => {
    if (from > pos) visit(pos, from);
    pos = Math.max(pos, to);
  });
  if (pos < length) visit(pos, length);
}

/** Turns every value the user has finished typing (with a comma) into a chip. */
function chipFinishedValues(chips: DecorationSet, state: EditorState): DecorationSet {
  const text = state.doc.toString();
  const added: Range<Decoration>[] = [];
  eachTyped(chips, text.length, (from, to) => {
    for (const segment of refSegments(text.slice(from, to))) {
      if (segment.finished && segment.value) {
        added.push(chip(segment.value, from + segment.from, from + segment.end));
      }
    }
  });
  return added.length > 0 ? chips.update({ add: added, sort: true }) : chips;
}

export interface ReferencesEditor {
  doc: string;
  extension: Extension;
  /** Every value in the editor, chipped or still being typed, ready to store. */
  read: (state: EditorState) => string[];
}

/**
 * Editing for External References. Each finished value is a chip — a replaced
 * range that is also atomic, so arrow keys step over it and Backspace/Delete
 * remove it whole. Stored values start as chips and are never re-split; only
 * text typed in between is parsed for new ones.
 */
export function referencesEditor(refs: string[]): ReferencesEditor {
  let doc = '';
  const initial: Range<Decoration>[] = [];
  for (const value of refs) {
    const from = doc.length;
    doc += `${value}, `;
    initial.push(chip(value, from, doc.length));
  }

  const chips = StateField.define<DecorationSet>({
    create: () => Decoration.set(initial, true),
    update: (value, tr) => {
      if (!tr.docChanged) return value;
      const mapped = value.map(tr.changes).update({ filter: (from, to) => to > from });
      return chipFinishedValues(mapped, tr.state);
    },
    provide: (field) => [
      EditorView.decorations.from(field),
      EditorView.atomicRanges.of((view) => view.state.field(field)),
    ],
  });

  const read = (state: EditorState): string[] => {
    const text = state.doc.toString();
    const values: { at: number; value: string }[] = [];
    const set = state.field(chips);
    set.between(0, text.length, (from, _to, deco) => {
      values.push({ at: from, value: (deco.spec.widget as RefChipWidget).value });
    });
    eachTyped(set, text.length, (from, to) => {
      for (const segment of refSegments(text.slice(from, to))) {
        values.push({ at: from + segment.from, value: segment.value });
      }
    });
    return normalizeRefs(values.sort((a, b) => a.at - b.at).map((v) => v.value));
  };

  return { doc, extension: chips, read };
}
