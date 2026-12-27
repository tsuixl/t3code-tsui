import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  EMPTY_THREAD_DOCUMENT_PREFERENCES,
  ThreadDocumentPreferences,
} from "@t3tools/client-runtime/state/thread-documents";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import {
  readLocalStorageValue,
  useLocalStorage,
  writeLocalStorageValue,
} from "../../hooks/useLocalStorage";

function preferencesKey(threadRef: ScopedThreadRef) {
  return `t3code.threadDocuments.${scopedThreadKey(threadRef)}`;
}

export function useThreadDocumentPreferences(threadRef: ScopedThreadRef) {
  const [preferences] = useLocalStorage(
    preferencesKey(threadRef),
    EMPTY_THREAD_DOCUMENT_PREFERENCES,
    ThreadDocumentPreferences,
  );
  return preferences;
}

export function readThreadDocumentPreferences(threadRef: ScopedThreadRef) {
  return readLocalStorageValue(
    preferencesKey(threadRef),
    EMPTY_THREAD_DOCUMENT_PREFERENCES,
    ThreadDocumentPreferences,
  );
}

export function updateThreadDocumentPreferences(
  threadRef: ScopedThreadRef,
  update: (current: ThreadDocumentPreferences) => ThreadDocumentPreferences,
): boolean {
  const current = readThreadDocumentPreferences(threadRef);
  const next = update(current);
  if (next === current) return false;
  writeLocalStorageValue(
    preferencesKey(threadRef),
    next,
    EMPTY_THREAD_DOCUMENT_PREFERENCES,
    ThreadDocumentPreferences,
    { keepRejected: true },
  );
  return true;
}
