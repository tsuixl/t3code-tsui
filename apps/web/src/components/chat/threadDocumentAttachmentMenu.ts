import { addThreadDocumentAttachment } from "@t3tools/client-runtime/state/thread-documents";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg } from "gt-react";
import type { MouseEventHandler } from "react";

import { contextMenuSourceOf } from "../../contextMenuSource";
import type { MessageResolver } from "../../i18n/messages";
import { readLocalApi } from "../../localApi";
import type { ChatFileAttachment } from "../../types";
import { reportMarkdownActionFailure } from "./markdownActionFailure";
import {
  ADD_TO_DOCUMENTS,
  showThreadDocumentFeedback,
  threadFileMenuPosition,
} from "./threadDocumentMenu";
import { updateThreadDocumentPreferences } from "./threadDocumentPreferences";

export function threadDocumentAttachmentContextMenu(
  threadRef: ScopedThreadRef | null,
  file: ChatFileAttachment,
  m: MessageResolver,
): MouseEventHandler<HTMLElement> | undefined {
  if (!threadRef || file.downloadable === false) return undefined;
  const { id: attachmentId, name } = file;
  return (event) => {
    const api = readLocalApi();
    if (!api || event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();

    void api.contextMenu
      .show(
        [{ id: "add-to-documents", label: m(ADD_TO_DOCUMENTS) }],
        threadFileMenuPosition(event),
        contextMenuSourceOf(event),
      )
      .then((clicked) => {
        if (clicked !== "add-to-documents") return;
        const changed = updateThreadDocumentPreferences(threadRef, (current) =>
          addThreadDocumentAttachment(current, attachmentId),
        );
        if (changed) showThreadDocumentFeedback(threadRef, m(msg("Added to documents")));
      })
      .catch((cause: unknown) =>
        reportMarkdownActionFailure({ operation: "show-file-context-menu", target: name }, cause),
      );
  };
}
