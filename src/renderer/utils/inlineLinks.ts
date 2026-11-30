import { Decoration, DecorationSet, EditorView, ViewPlugin, ViewUpdate, WidgetType } from '@codemirror/view';
import { findInlineLinks } from './todoRefs';

class InlineLinkWidget extends WidgetType {
  constructor(readonly label: string, readonly href: string) {
    super();
  }

  eq(other: InlineLinkWidget): boolean {
    return other.label === this.label && other.href === this.href;
  }

  toDOM(): HTMLElement {
    const link = document.createElement('a');
    link.className = 'todo-description__link';
    link.textContent = this.label;
    link.href = this.href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.title = this.href;
    // Opening the link must not also start editing the description.
    link.addEventListener('click', (e) => e.stopPropagation());
    return link;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

function decorate(view: EditorView): DecorationSet {
  return Decoration.set(findInlineLinks(view.state.doc.toString()).map((link) =>
    Decoration.replace({ widget: new InlineLinkWidget(link.label, link.href) }).range(link.from, link.to)));
}

/**
 * Shows each `[text|address]` as just its text, linked. For read-only display
 * only: while editing, the raw syntax is what the user edits.
 */
export const renderedInlineLinks = ViewPlugin.fromClass(class {
  decorations: DecorationSet;

  constructor(view: EditorView) {
    this.decorations = decorate(view);
  }

  update(update: ViewUpdate): void {
    if (update.docChanged) this.decorations = decorate(update.view);
  }
}, { decorations: (plugin) => plugin.decorations });
