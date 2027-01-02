import { useRef } from 'react';
import { useNavigate } from 'react-router-dom';

/**
 * Opens a draft in the Draft Game page from a tool handler, as soon as it is
 * saved: the draft is edited there, beside the chat, never inside a chat
 * message. The page follows the chat's later revisions (`notifyDraftChanged`).
 */
export function useOpenDraft(): (draftId: string) => void {
  const navigate = useNavigate();
  // Handlers are made once (deps: []), so they read the latest navigate.
  const ref = useRef(navigate);
  ref.current = navigate;
  return useRef((draftId: string) => ref.current(`/games/drafts/${draftId}`)).current;
}
