import React from 'react';
import ConfirmDialog from './ConfirmDialog';

interface Props {
  number: number;
  onConfirm: () => void;
  onCancel: () => void;
}

export default function PrSwitchConfirm({ number, onConfirm, onCancel }: Props): React.ReactElement {
  return (
    <ConfirmDialog
      message="Leave the review in progress?"
      detail={
        'You have unsubmitted review comments. They stay on GitHub as a pending review, '
        + `but opening #${number} will close this view of them.`
      }
      confirmLabel="OPEN ANYWAY"
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  );
}
