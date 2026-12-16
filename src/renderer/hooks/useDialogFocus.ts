import { RefObject, useEffect, useRef } from 'react';
import { FOCUSABLE_SELECTOR } from '../dashboard/usePanelFocus';

export function useDialogFocus(dialogRef: RefObject<HTMLElement>, shouldRestore: () => boolean = () => true): void {
  const openerRef = useRef(document.activeElement);
  const restoreRef = useRef(shouldRestore);
  restoreRef.current = shouldRestore;

  useEffect(() => {
    const handler = (event: KeyboardEvent): void => {
      if (event.key !== 'Tab') return;
      const dialog = dialogRef.current;
      if (!dialog) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.ctrlKey || event.altKey || event.metaKey) return;
      const focusables = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
        .filter((node) => node.getClientRects().length > 0);
      if (!focusables.length) return;
      const index = focusables.indexOf(document.activeElement as HTMLElement);
      const next = index === -1 ? (event.shiftKey ? focusables.length - 1 : 0)
        : (index + (event.shiftKey ? -1 : 1) + focusables.length) % focusables.length;
      focusables[next].focus();
    };
    document.addEventListener('keydown', handler, true);
    return () => {
      document.removeEventListener('keydown', handler, true);
      const opener = openerRef.current;
      if (restoreRef.current() && opener instanceof HTMLElement && opener.isConnected && opener.getClientRects().length > 0) opener.focus();
    };
  }, [dialogRef]);
}
