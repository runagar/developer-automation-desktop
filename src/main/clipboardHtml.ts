import { execFile } from 'child_process';
import { clipboard } from 'electron';

const WL_PASTE_TIMEOUT_MS = 1000;

/**
 * The clipboard as HTML, or '' when it holds none.
 *
 * DAD runs under XWayland, and WSLg bridges the Windows clipboard's HTML to
 * Wayland clients only: an X11 client such as Electron sees plain text alone.
 * A link copied in Edge is an `<a>` titled with the page title, but X11 gets
 * just the address. So when Electron has no HTML, ask the Wayland clipboard
 * directly. A missing `wl-paste` simply means no HTML.
 */
export function readClipboardHtml(): Promise<string> {
  const html = clipboard.readHTML();
  if (html) return Promise.resolve(html);
  return new Promise((resolve) => {
    execFile(
      'wl-paste', ['--no-newline', '--type', 'text/html'],
      { timeout: WL_PASTE_TIMEOUT_MS },
      (error, stdout) => resolve(error ? '' : stdout),
    );
  });
}
