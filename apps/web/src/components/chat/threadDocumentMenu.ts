import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { executeAtomQuery, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  addThreadDocumentFile,
  threadDocumentFilePath,
} from "@t3tools/client-runtime/state/thread-documents";
import { AuthFilesystemReadScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  OrchestrationV2FileChangeDetail,
  OrchestrationV2ProjectedTurnItem,
} from "@t3tools/contracts/orchestrationV2";
import {
  isAbsolutePath,
  isNetworkPath,
  isWindowsAbsolutePath,
  stripSlashPrefixedWindowsDrive,
} from "@t3tools/shared/path";
import { type M, msg } from "gt-react";
import type { MouseEvent } from "react";

import { contextMenuSourceOf } from "../../contextMenuSource";
import { readLocalApi } from "../../localApi";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { projectEnvironment } from "../../state/projects";
import { readEnvironmentScope } from "../../state/session";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { reportMarkdownActionFailure } from "./markdownActionFailure";
import { updateThreadDocumentPreferences } from "./threadDocumentPreferences";

export const ADD_TO_DOCUMENTS = msg("Add to documents");

export function showThreadDocumentFeedback(threadRef: ScopedThreadRef, title: string) {
  toastManager.add({
    id: `thread-documents:${scopedThreadKey(threadRef)}`,
    type: "success",
    title,
    timeout: 1800,
    data: { threadRef },
  });
}

function saveThreadDocumentFile(threadRef: ScopedThreadRef, cwd: string, path: string, m: M) {
  const changed = updateThreadDocumentPreferences(threadRef, (current) => {
    const next = addThreadDocumentFile(current, path, cwd);
    // Adding an existing entry would otherwise move it to the front of the manual list.
    return next.added.length === current.added.length &&
      next.removed.length === current.removed.length &&
      next.missing === current.missing
      ? current
      : next;
  });
  if (changed) showThreadDocumentFeedback(threadRef, m(msg("Added to documents")));
}

export function threadFileChangeDocumentPaths(
  projected: OrchestrationV2ProjectedTurnItem | undefined,
  threadRef: ScopedThreadRef | null | undefined,
  change?: OrchestrationV2FileChangeDetail,
): readonly string[] {
  const item = projected?.item;
  if (
    !threadRef ||
    item?.type !== "file_change" ||
    item.status !== "completed" ||
    item.toolNonExecutionKind !== undefined
  ) {
    return [];
  }
  const changes = change ? [change] : item.changes;
  const paths = changes?.length
    ? changes.flatMap(({ operation, path }) =>
        /^(delete|deleted|remove|removed)$/i.test(operation) ? [] : [path],
      )
    : item.operation === "delete" || item.operation === "move"
      ? []
      : [item.fileName];
  return projected?.sourceThreadId === threadRef.threadId
    ? paths
    : paths.filter((path) => isAbsolutePath(path));
}

export function resolveThreadDocumentFiles(
  threadRef: ScopedThreadRef,
  cwd: string,
  paths: readonly string[],
): readonly string[] {
  const root = stripSlashPrefixedWindowsDrive(cwd);
  if (
    !isAbsolutePath(root) ||
    isNetworkPath(root) ||
    !readEnvironmentScope(threadRef.environmentId, AuthFilesystemReadScope)
  ) {
    return [];
  }
  const candidates = new Map<string, string>();
  const windows = isWindowsAbsolutePath(root);
  for (const path of paths) {
    if (path.trim() === "") continue;
    const filePath = threadDocumentFilePath(path, root);
    if (filePath === null) continue;
    const key = windows ? filePath.toLowerCase() : filePath;
    if (!candidates.has(key)) candidates.set(key, filePath);
  }
  return [...candidates.values()];
}

export async function validateAndAddThreadDocumentFile(
  threadRef: ScopedThreadRef,
  cwd: string,
  path: string | (() => Promise<string>),
  m: M,
) {
  const { environmentId } = threadRef;
  if (!readEnvironmentScope(environmentId, AuthFilesystemReadScope)) {
    showDocumentFileUnavailable(threadRef, m);
    return;
  }

  let resolvedPath: string;
  try {
    resolvedPath = typeof path === "string" ? path : await path();
  } catch (cause) {
    showDocumentFileUnavailable(threadRef, m, thrownErrorMessage(cause, m));
    return;
  }
  const [filePath] = resolveThreadDocumentFiles(threadRef, cwd, [resolvedPath]);
  if (filePath === undefined) {
    showDocumentFileUnavailable(threadRef, m);
    return;
  }

  const signal = AbortSignal.timeout(15_000);
  const result = await executeAtomQuery(
    appAtomRegistry,
    projectEnvironment.threadDocumentFileStatus({
      environmentId,
      input: { cwd, paths: [filePath] },
    }),
    { refresh: true, signal, reportFailure: false, reportDefect: false },
  );
  if (
    !signal.aborted &&
    result._tag === "Success" &&
    result.value.present.includes(filePath) &&
    readEnvironmentScope(environmentId, AuthFilesystemReadScope)
  ) {
    saveThreadDocumentFile(threadRef, cwd, filePath, m);
    return;
  }

  const error =
    !signal.aborted && result._tag === "Failure" ? squashAtomCommandFailure(result) : null;
  showDocumentFileUnavailable(threadRef, m, thrownErrorMessage(error, m));
}

function showDocumentFileUnavailable(
  threadRef: ScopedThreadRef,
  m: M,
  description?: string | null,
) {
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title: m(msg("Unable to open file")),
      description:
        description ??
        m(msg("The file could not be accessed or read. It may be missing or inaccessible.")),
      data: { threadRef },
    }),
  );
}

export function threadFileMenuPosition(event: MouseEvent<HTMLElement>) {
  if (event.clientX !== 0 || event.clientY !== 0) {
    return { x: event.clientX, y: event.clientY };
  }
  const bounds = event.currentTarget.getBoundingClientRect();
  return { x: bounds.left, y: bounds.bottom };
}

export function threadFileDocumentContextMenu(
  threadRef: ScopedThreadRef | null | undefined,
  cwd: string | undefined,
  paths: readonly string[],
  m: M,
) {
  if (!threadRef || !cwd || paths.length === 0) return undefined;
  return (event: MouseEvent<HTMLElement>) => {
    const api = readLocalApi();
    if (!api || event.defaultPrevented) return;
    const files = resolveThreadDocumentFiles(threadRef, cwd, paths);
    if (files.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    const position = threadFileMenuPosition(event);
    const source = contextMenuSourceOf(event);
    void (async () => {
      try {
        const clicked = await api.contextMenu.show(
          [
            files.length === 1
              ? { id: "0", label: m(ADD_TO_DOCUMENTS) }
              : {
                  id: "add-to-documents",
                  label: m(ADD_TO_DOCUMENTS),
                  children: files.map((path, index) => ({ id: String(index), label: path })),
                },
          ],
          position,
          source,
        );
        const path = clicked === null ? undefined : files[Number(clicked)];
        if (path !== undefined) await validateAndAddThreadDocumentFile(threadRef, cwd, path, m);
      } catch (cause) {
        reportMarkdownActionFailure(
          { operation: "show-file-context-menu", target: paths[0] ?? "" },
          cause,
        );
      }
    })();
  };
}
