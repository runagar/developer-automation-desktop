import React, { useLayoutEffect, useRef, useState } from 'react';
import { Dropdown, DropdownItem, DropdownSection, useDismiss } from './dropdown';
import type { SessionPrLinkInput } from '../../main/types';
import { useAgentHandoffStore } from '../stores/agentHandoffStore';
import { focusOwningPanel } from '../dashboard/usePanelFocus';
import './PrContextMenu.css';

export interface MenuPosition {
  x: number;
  y: number;
}

export interface PrMenuItem {
  label: string;
  onClick: () => void;
}

interface Props extends MenuPosition {
  url: string;
  pr?: SessionPrLinkInput;
  extraItems?: PrMenuItem[];
  onClose: () => void;
}

export default function PrContextMenu({ x, y, url, pr, extraItems = [], onClose }: Props): React.ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: x, top: y });

  useDismiss(ref, true, onClose);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    setPosition({
      left: Math.max(0, Math.min(x, window.innerWidth - width)),
      top: Math.max(0, Math.min(y, window.innerHeight - height)),
    });
  }, [x, y]);

  const copyLink = (): void => {
    window.dad.clipboardWrite(url);
    onClose();
  };

  const chooseSession = (mode: 'link' | 'notify'): void => {
    if (!pr) return;
    if (ref.current) focusOwningPanel(ref.current);
    useAgentHandoffStore.getState().openPicker(pr, mode);
    onClose();
  };

  return (
    <Dropdown
      ref={ref}
      className="pr-context-menu"
      anchorToParent={false}
      style={{ position: 'fixed', ...position }}
    >
      <DropdownSection label="Pull request">
        <DropdownItem onClick={copyLink}>Copy link to GitHub</DropdownItem>
        {pr && <>
          <DropdownItem onClick={() => chooseSession('notify')}>Notify agent…</DropdownItem>
          <DropdownItem onClick={() => chooseSession('link')}>Link to session…</DropdownItem>
        </>}
        {extraItems.map((item) => (
          <DropdownItem
            key={item.label}
            onClick={() => {
              item.onClick();
              onClose();
            }}
          >
            {item.label}
          </DropdownItem>
        ))}
      </DropdownSection>
    </Dropdown>
  );
}
