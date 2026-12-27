import { useAtomValue } from "@effect/atom-react";
import { projectPanelPath } from "@t3tools/client-runtime/project-entry-path";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import {
  applyThreadDocumentFileStatus,
  deriveThreadDocumentSource,
  groupThreadDocuments,
  moveThreadDocument,
  reconcileThreadDocumentPreferences,
  setThreadDocumentState,
  threadDocumentCheckPaths,
  threadDocumentDirectories,
  threadDocumentMoveBounds,
  type ThreadDocument,
  type ThreadDocumentMove,
} from "@t3tools/client-runtime/state/thread-documents";
import { AuthFilesystemReadScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg, T, useGT, useMessages } from "gt-react";
import {
  ArrowDownIcon,
  ArrowDownToLineIcon,
  ArrowUpIcon,
  ArrowUpToLineIcon,
  ChevronDownIcon,
  FilesIcon,
  FileTextIcon,
  ListTodoIcon,
  MoreHorizontalIcon,
  PinIcon,
  PinOffIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { openContextMenuFromKeyboard } from "../../contextMenuSource";
import { cn } from "../../lib/utils";
import { useRightPanelStore } from "../../rightPanelStore";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { projectEnvironment } from "../../state/projects";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { environmentThreadDetails } from "../../state/threads";
import { openFilePreviewDialog } from "../files/FilePreviewDialog";
import { Badge } from "../ui/badge";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { resolvePanelFilePath } from "./ChatMarkdownMedia";
import { openAttachmentDocumentPreviewDialog, openPlanPreviewDialog } from "./PlanPreviewDialog";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import {
  THREAD_DETAILS_PANEL_CHEVRON_CLASS,
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
  THREAD_DETAILS_PANEL_SPLIT_GROUP_CLASS,
  THREAD_DETAILS_PANEL_SPLIT_SEPARATOR_CLASS,
} from "./threadDetailsPanelStyles";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { showThreadDocumentFeedback } from "./threadDocumentMenu";
import {
  readThreadDocumentPreferences,
  updateThreadDocumentPreferences,
  useThreadDocumentPreferences,
} from "./threadDocumentPreferences";

type DocumentState = Parameters<typeof setThreadDocumentState>[2];
type MoveDocument = (id: string, move: ThreadDocumentMove, restoreFocus: boolean) => void;

function ThreadDocumentRow({
  document,
  threadRef,
  cwd,
  directory,
  pinned,
  canMoveUp,
  canMoveDown,
  onChange,
  onMove,
}: {
  readonly document: ThreadDocument;
  readonly threadRef: ScopedThreadRef;
  readonly cwd: string | null;
  readonly directory: string | undefined;
  readonly pinned: boolean;
  readonly canMoveUp: boolean;
  readonly canMoveDown: boolean;
  readonly onChange: (id: string, state: DocumentState) => void;
  readonly onMove: MoveDocument;
}) {
  const gt = useGT();
  const [menuOpen, setMenuOpen] = useState(false);
  const label = document.title?.trim() || gt`Proposed plan`;
  const Icon = document.kind === "plan" ? ListTodoIcon : FileTextIcon;
  const PinActionIcon = pinned ? PinOffIcon : PinIcon;

  return (
    <li
      className={THREAD_DETAILS_PANEL_SPLIT_GROUP_CLASS}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        setMenuOpen(true);
      }}
    >
      <SharedTooltipTrigger
        label={document.kind === "file" ? document.path : label}
        render={
          <ThreadDetailsControl
            part="primary"
            aria-description={pinned ? gt`Pinned` : undefined}
            onKeyDown={openContextMenuFromKeyboard}
            onClick={() => {
              useRightPanelStore.getState().setThreadPanelOpen(threadRef, "popover", false);
              if (document.kind === "file") {
                openFilePreviewDialog(
                  threadRef,
                  resolvePanelFilePath(
                    threadRef,
                    projectPanelPath(document.path),
                    cwd ?? undefined,
                  ),
                );
                return;
              }
              if (document.kind === "attachment") {
                openAttachmentDocumentPreviewDialog(threadRef, document.attachment);
              } else {
                openPlanPreviewDialog(threadRef, document);
              }
            }}
          >
            <Icon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
            {directory === undefined ? (
              <span
                className="min-w-0 flex-1 truncate"
                dir={document.kind === "file" ? "ltr" : "auto"}
              >
                {label}
              </span>
            ) : (
              <span className="min-w-0 flex-1" dir="ltr">
                <span className="block truncate leading-3.5">{label}</span>
                <span
                  className="block truncate text-left text-3xs leading-3 font-normal text-muted-foreground"
                  dir="rtl"
                >
                  <bdi dir="ltr">{directory}</bdi>
                </span>
              </span>
            )}
            {pinned ? <PinIcon aria-hidden className="size-3.5 text-muted-foreground" /> : null}
            {document.kind === "plan" ? (
              <Badge size="sm" variant="secondary">
                {gt({ context: "badge, noun" })`Plan`}
              </Badge>
            ) : null}
          </ThreadDetailsControl>
        }
      />
      <span aria-hidden className={THREAD_DETAILS_PANEL_SPLIT_SEPARATOR_CLASS} />
      <Menu open={menuOpen} onOpenChange={setMenuOpen}>
        <MenuTrigger
          data-thread-document-menu={document.id}
          render={
            <ThreadDetailsControl part="secondary" aria-label={gt`More actions for ${{ label }}`} />
          }
          onClick={(event) => event.stopPropagation()}
          onKeyDown={openContextMenuFromKeyboard}
        >
          <MoreHorizontalIcon aria-hidden className="size-4 text-muted-foreground" />
        </MenuTrigger>
        <MenuPopup
          align="end"
          onClick={(event) => event.stopPropagation()}
          onContextMenu={(event) => event.stopPropagation()}
        >
          <MenuItem onClick={() => onChange(document.id, pinned ? "normal" : "pinned")}>
            <PinActionIcon aria-hidden />
            {pinned ? <T>Unpin</T> : <T>Pin</T>}
          </MenuItem>
          <MenuSeparator />
          <MenuItem
            disabled={!canMoveUp}
            onClick={(event) => onMove(document.id, "first", event.detail === 0)}
          >
            <ArrowUpToLineIcon aria-hidden />
            <T context="reordering documents">Move to top</T>
          </MenuItem>
          <MenuItem
            disabled={!canMoveUp}
            onClick={(event) => onMove(document.id, "up", event.detail === 0)}
          >
            <ArrowUpIcon aria-hidden />
            <T context="reordering documents">Move up</T>
          </MenuItem>
          <MenuItem
            disabled={!canMoveDown}
            onClick={(event) => onMove(document.id, "down", event.detail === 0)}
          >
            <ArrowDownIcon aria-hidden />
            <T context="reordering documents">Move down</T>
          </MenuItem>
          <MenuItem
            disabled={!canMoveDown}
            onClick={(event) => onMove(document.id, "last", event.detail === 0)}
          >
            <ArrowDownToLineIcon aria-hidden />
            <T context="reordering documents">Move to bottom</T>
          </MenuItem>
          <MenuSeparator />
          <MenuItem onClick={() => onChange(document.id, "removed")}>
            <XIcon aria-hidden />
            {gt`Remove from documents`}
          </MenuItem>
        </MenuPopup>
      </Menu>
    </li>
  );
}

function ThreadDocumentList({
  documents,
  group,
  threadRef,
  cwd,
  directories,
  pinnedIds,
  moveBounds,
  compact,
  onChange,
  onMove,
}: {
  readonly documents: readonly ThreadDocument[];
  readonly group: "primary" | "more";
  readonly threadRef: ScopedThreadRef;
  readonly cwd: string | null;
  readonly directories: ReadonlyMap<string, string>;
  readonly pinnedIds: ReadonlySet<string>;
  readonly moveBounds: ReturnType<typeof threadDocumentMoveBounds>;
  readonly compact: boolean;
  readonly onChange: (id: string, state: DocumentState) => void;
  readonly onMove: MoveDocument;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const primary = group === "primary";

  return (
    <>
      {primary ? null : (
        <ThreadDetailsControl
          data-thread-documents-more=""
          aria-expanded={expanded}
          onClick={() => setExpanded((current) => !current)}
        >
          <FilesIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
          <span className={cn("min-w-0 flex-1 truncate", THREAD_DETAILS_PANEL_LABEL_CLASS)}>
            {gt`More documents`}
          </span>
          <span className="shrink-0 text-xs font-normal text-muted-foreground tabular-nums">
            {documents.length}
          </span>
          <ChevronDownIcon
            aria-hidden
            className={cn(THREAD_DETAILS_PANEL_CHEVRON_CLASS, !expanded && "-rotate-90")}
          />
        </ThreadDetailsControl>
      )}
      {primary || expanded ? (
        <ul
          className={primary ? undefined : cn("overflow-y-auto", compact ? "max-h-24" : "max-h-40")}
        >
          {documents.map((document) => {
            const bounds = moveBounds.get(document.id);
            return (
              <ThreadDocumentRow
                key={document.id}
                document={document}
                threadRef={threadRef}
                cwd={cwd}
                directory={directories.get(document.id)}
                pinned={pinnedIds.has(document.id)}
                canMoveUp={bounds?.canMoveUp ?? false}
                canMoveDown={bounds?.canMoveDown ?? false}
                onChange={onChange}
                onMove={onMove}
              />
            );
          })}
        </ul>
      ) : null}
    </>
  );
}

export function ThreadDetailsDocuments({
  threadRef,
  cwd,
  compact,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly cwd: string | null;
  readonly compact: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const { environmentId } = threadRef;
  const itemsAtom = environmentThreadDetails.quietVisibleTurnItemsAtom(threadRef);
  const summariesAtom = environmentThreadDetails.checkpointSummariesAtom(threadRef);
  const items = useAtomValue(itemsAtom);
  const summaries = useAtomValue(summariesAtom);
  const canRead = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const storedPreferences = useThreadDocumentPreferences(threadRef);
  const m = useMessages();
  const source = deriveThreadDocumentSource(items, summaries, cwd);
  const preferences =
    cwd === null
      ? storedPreferences
      : reconcileThreadDocumentPreferences(storedPreferences, source, cwd);
  const groups = groupThreadDocuments(source.documents, preferences, cwd, items);
  const visibleCount = groups.primary.length + groups.more.length;
  const checkMode =
    canRead &&
    cwd !== null &&
    (expanded || visibleCount === 0) &&
    threadDocumentCheckPaths(groups, preferences, cwd).length > 0
      ? expanded
        ? "expanded"
        : "empty"
      : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- persist reconciled history to the shared storage key
  useEffect(() => {
    if (preferences === storedPreferences) return;
    updateThreadDocumentPreferences(threadRef, (current) =>
      reconcileThreadDocumentPreferences(current, source, cwd),
    );
  }, [threadRef, storedPreferences, preferences, source, cwd]);

  const checkFiles = useEffectEvent(async (checkCwd: string, signal: AbortSignal) => {
    if (
      checkMode === null ||
      checkCwd !== cwd ||
      !readEnvironmentScope(environmentId, AuthFilesystemReadScope)
    )
      return;
    const stored = readThreadDocumentPreferences(threadRef);
    const previous = JSON.stringify(stored);
    const current = reconcileThreadDocumentPreferences(stored, source, checkCwd);
    const paths = threadDocumentCheckPaths(
      groupThreadDocuments(source.documents, current, checkCwd, items),
      current,
      checkCwd,
    );
    if (paths.length === 0) return;
    const result = await executeAtomQuery(
      appAtomRegistry,
      projectEnvironment.threadDocumentFileStatus({
        environmentId,
        input: { cwd: checkCwd, paths },
      }),
      { refresh: true, signal, reportFailure: false, reportDefect: false },
    );
    if (
      signal.aborted ||
      result._tag !== "Success" ||
      (result.value.missing.length === 0 && result.value.present.length === 0) ||
      !readEnvironmentScope(environmentId, AuthFilesystemReadScope) ||
      appAtomRegistry.get(itemsAtom) !== items ||
      appAtomRegistry.get(summariesAtom) !== summaries
    ) {
      return;
    }
    updateThreadDocumentPreferences(threadRef, (current) =>
      JSON.stringify(current) === previous
        ? applyThreadDocumentFileStatus(
            reconcileThreadDocumentPreferences(current, source, checkCwd),
            result.value,
            checkCwd,
          )
        : current,
    );
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- check the host on open and recover hidden documents on focus
  useEffect(() => {
    if (checkMode === null || cwd === null) return;
    let controller: AbortController | undefined;
    const refresh = () => {
      controller?.abort();
      controller = new AbortController();
      void checkFiles(cwd, AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]));
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      controller?.abort();
      window.removeEventListener("focus", refresh);
    };
  }, [checkMode, cwd]);

  if (visibleCount === 0) return null;

  const directories = threadDocumentDirectories(groups, cwd);
  const pinnedIds = new Set(preferences.pinned);
  const moveBounds = threadDocumentMoveBounds(groups, preferences);
  const heading = m(msg("Documents"));
  const onChange = (id: string, state: DocumentState) => {
    updateThreadDocumentPreferences(threadRef, (current) =>
      setThreadDocumentState(
        cwd === null ? current : reconcileThreadDocumentPreferences(current, source, cwd),
        id,
        state,
        cwd,
      ),
    );
    if (state === "removed") {
      showThreadDocumentFeedback(threadRef, m(msg("Removed from documents")));
    }
  };
  const onMove: MoveDocument = (id, move, restoreFocus) => {
    const changed = updateThreadDocumentPreferences(threadRef, (current) => {
      const reconciled =
        cwd === null ? current : reconcileThreadDocumentPreferences(current, source, cwd);
      return moveThreadDocument(
        reconciled,
        groupThreadDocuments(source.documents, reconciled, cwd, items),
        id,
        move,
      );
    });
    const list = listRef.current;
    if (!changed || !restoreFocus || !list) return;

    // Moving between lists unmounts the trigger that the closing menu normally focuses.
    list.ownerDocument.defaultView?.requestAnimationFrame(() => {
      if (listRef.current !== list || !list.isConnected) return;
      const target =
        list.querySelector<HTMLButtonElement>(`[data-thread-document-menu="${CSS.escape(id)}"]`) ??
        list.querySelector<HTMLButtonElement>(
          '[data-thread-documents-more][aria-expanded="false"]',
        );
      target?.focus();
    });
  };

  return (
    <ThreadDetailsSection
      headingId="thread-details-documents-heading"
      title={heading}
      showHeading={false}
      separated={false}
    >
      <ThreadDetailsControl
        aria-expanded={expanded}
        onClick={() => setExpanded((current) => !current)}
      >
        <FilesIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
        <span className={cn("min-w-0 flex-1 truncate", THREAD_DETAILS_PANEL_LABEL_CLASS)}>
          {heading}
        </span>
        <span className="shrink-0 tabular-nums">{visibleCount}</span>
        <ChevronDownIcon
          aria-hidden
          className={cn(THREAD_DETAILS_PANEL_CHEVRON_CLASS, !expanded && "-rotate-90")}
        />
      </ThreadDetailsControl>
      {expanded ? (
        <div ref={listRef} data-thread-details-document-list className="pt-1">
          {(["primary", "more"] as const).map((group) =>
            groups[group].length === 0 ? null : (
              <ThreadDocumentList
                key={group}
                group={group}
                documents={groups[group]}
                threadRef={threadRef}
                cwd={cwd}
                directories={directories}
                pinnedIds={pinnedIds}
                moveBounds={moveBounds}
                compact={compact}
                onChange={onChange}
                onMove={onMove}
              />
            ),
          )}
        </div>
      ) : null}
    </ThreadDetailsSection>
  );
}
