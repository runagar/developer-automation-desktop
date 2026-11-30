import { Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { isHttpUrl, pastedLink } from './todoRefs';

async function linkText(html: string, plain: string): Promise<string> {
  const direct = pastedLink(html, plain);
  if (direct) return direct;
  const wayland = await window.dad.clipboardReadHtml().catch(() => '');
  return pastedLink(wayland, plain) ?? plain;
}

/**
 * Pasting a copied link inserts `[title|address]` instead of the bare address.
 * Edge (like most browsers) copies a link as an `<a>` titled with the page
 * title, with only the address as plain text. That HTML usually reaches DAD
 * through the main process alone (see `readClipboardHtml`), so the text lands
 * a moment after the paste. Anything other than a lone address pastes as usual.
 */
export function linkPaste(): Extension {
  return EditorView.domEventHandlers({
    paste: (event, view) => {
      const plain = event.clipboardData?.getData('text/plain').trim() ?? '';
      if (!isHttpUrl(plain)) return false;
      event.preventDefault();
      const html = event.clipboardData?.getData('text/html') ?? '';
      const docAtPaste = view.state.doc;
      const { from, to } = view.state.selection.main;
      void linkText(html, plain).then((insert) => {
        if (!view.dom.isConnected) return;
        const range = view.state.doc === docAtPaste ? { from, to } : view.state.selection.main;
        view.dispatch({
          changes: { from: range.from, to: range.to, insert },
          selection: { anchor: range.from + insert.length },
          userEvent: 'input.paste',
          scrollIntoView: true,
        });
      });
      return true;
    },
  });
}
