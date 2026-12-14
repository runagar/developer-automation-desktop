import { useCallback, useRef, useState } from 'react';
import { PrRef } from '../../main/types';
import { selectIntent, useGitHubStore } from '../stores/githubStore';

export interface OpenPullRequest {
  open: (ref: PrRef) => void;
  pending: PrRef | null;
  confirm: () => void;
  cancel: () => void;
}

export function useOpenPullRequest(reveal?: () => void): OpenPullRequest {
  const [pending, setPending] = useState<PrRef | null>(null);
  const revealRef = useRef(reveal);
  revealRef.current = reveal;

  const open = useCallback((ref: PrRef) => {
    const target = { owner: ref.owner, repo: ref.repo, number: ref.number };
    const { selection, detail, select, reloadDetail } = useGitHubStore.getState();
    const intent = selectIntent(selection, detail, target);
    if (intent === 'confirm') {
      setPending(target);
      return;
    }
    revealRef.current?.();
    if (intent === 'reload') void reloadDetail();
    if (intent === 'select') select(target);
  }, []);

  const confirm = useCallback(() => {
    if (!pending) return;
    setPending(null);
    revealRef.current?.();
    useGitHubStore.getState().select(pending);
  }, [pending]);

  const cancel = useCallback(() => setPending(null), []);

  return { open, pending, confirm, cancel };
}
