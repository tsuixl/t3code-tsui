import {
  addThreadDocumentAttachment,
  EMPTY_THREAD_DOCUMENT_PREFERENCES,
  isThreadDocumentPreferencesEmpty,
  type ThreadDocumentPreferences,
} from "@t3tools/client-runtime/state/thread-documents";
import * as Equal from "effect/Equal";
import { msg } from "gt-i18n";

import { m } from "../../i18n/messages.ts";
import {
  preferencesLoadedAtom,
  readPreferences,
  savePreferences,
} from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { alert } from "../../ui/uikit.ts";

export function addAttachmentToThreadDocuments(threadKey: string, attachmentId: string): void {
  updateThreadDocumentPreferences(threadKey, (current) =>
    addThreadDocumentAttachment(current, attachmentId),
  );
}

export function updateThreadDocumentPreferences(
  threadKey: string,
  update: (preferences: ThreadDocumentPreferences) => ThreadDocumentPreferences,
  signal?: AbortSignal,
): void {
  if (signal?.aborted || threadKey === "" || !appAtomRegistry.get(preferencesLoadedAtom)) return;
  const stored = readPreferences().threadDocumentPreferences;
  const current = stored[threadKey] ?? EMPTY_THREAD_DOCUMENT_PREFERENCES;
  const next = update(current);
  if (Equal.equals(next, current)) return;
  const byKey = { ...stored };
  if (isThreadDocumentPreferencesEmpty(next)) delete byKey[threadKey];
  else byKey[threadKey] = next;
  void savePreferences({ threadDocumentPreferences: byKey }).catch(() => {
    if (!signal?.aborted) alert(m(msg("Could not save document preferences")), "");
  });
}
