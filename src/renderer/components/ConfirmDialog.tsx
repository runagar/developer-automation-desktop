import React, { useEffect, useRef } from 'react';
import { useEscape } from '../hooks/useEscape';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { useTopLayer } from './dropdown';
import './ConfirmDialog.css';

interface Props {
  message: string;
  detail?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
}

export default function ConfirmDialog({
  message,
  detail,
  confirmLabel = 'CONFIRM',
  cancelLabel = 'CANCEL',
  onConfirm,
  onCancel,
}: Props): React.ReactElement {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogFocus(dialogRef);

  // Focus the safe (cancel) button by default so Enter/Space don't accidentally confirm.
  useEffect(() => {
    cancelRef.current?.focus();
  }, []);

  // Raised into the top layer: a dialog opened from inside a panel is
  // otherwise confined to that panel's stacking context, under the TODO list.
  const overlayRef = useRef<HTMLDivElement>(null);
  useTopLayer(overlayRef, { anchorToParent: false });

  // Escape cancels. Shared so every dialog and popover consumes the key the
  // same way; this one previously listened in the bubble phase and let it
  // through to whatever was behind the modal.
  useEscape(true, onCancel);

  return (
    <div ref={overlayRef} className="dialog-overlay" onClick={onCancel}>
      <div
        ref={dialogRef}
        className="confirm-dialog"
        data-focus-trap=""
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-msg"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="confirm-dialog__header">⚠ CONFIRM ACTION</div>
        <p id="confirm-msg" className="confirm-dialog__message">{message}</p>
        {detail && <p className="confirm-dialog__detail">{detail}</p>}
        <div className="confirm-dialog__actions">
          <button
            className="btn btn--danger confirm-dialog__btn"
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
          <button
            ref={cancelRef}
            className="btn confirm-dialog__btn"
            onClick={onCancel}
          >
            {cancelLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
