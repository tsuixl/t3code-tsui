import { useAtomValue } from "@effect/atom-react";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import {
  applyThreadDocumentFileStatus,
  deriveThreadDocumentSource,
  EMPTY_THREAD_DOCUMENT_PREFERENCES,
  groupThreadDocuments,
  isThreadDocumentPreferencesEmpty,
  moveThreadDocument,
  reconcileThreadDocumentPreferences,
  setThreadDocumentState,
  threadDocumentCheckPaths,
  threadDocumentDirectories,
  threadDocumentMoveBounds,
  type ThreadDocument,
  type ThreadDocumentMove,
  type ThreadDocumentPreferences,
} from "@t3tools/client-runtime/state/thread-documents";
import { AuthFilesystemReadScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Equal from "effect/Equal";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg, useMessages } from "gt-react-native";
import { useLayoutEffect, useMemo } from "react";

import type { AppBarMenuItem } from "../../components/ui/AppBar.types";
import { useAppActive } from "../../lib/appState";
import { useStableCallback } from "../../lib/useStableCallback";
import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { projectEnvironment } from "../../state/projects";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { environmentThreadDetails } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";

const DOCUMENT_MOVES = [
  {
    id: "first",
    label: msg({ context: "reorder a thread document" })`Move to top`,
    icon: "arrow.up.circle",
    bound: "canMoveUp",
  },
  {
    id: "up",
    label: msg({ context: "reorder a thread document" })`Move up`,
    icon: "arrow.up",
    bound: "canMoveUp",
  },
  {
    id: "down",
    label: msg({ context: "reorder a thread document" })`Move down`,
    icon: "arrow.down",
    bound: "canMoveDown",
  },
  {
    id: "last",
    label: msg({ context: "reorder a thread document" })`Move to bottom`,
    icon: "arrow.down.circle",
    bound: "canMoveDown",
  },
] as const;

export function useUpdateThreadDocumentPreferences(threadKey: string) {
  const save = useAtomCommand(saveMobilePreferences);
  return useStableCallback(
    (
      update: (preferences: ThreadDocumentPreferences) => ThreadDocumentPreferences,
      signal?: AbortSignal,
    ) => {
      const result = appAtomRegistry.get(mobilePreferencesAtom);
      if (signal?.aborted || threadKey === "" || !AsyncResult.isSuccess(result) || result.waiting) {
        return;
      }
      const stored =
        result.value.threadDocumentPreferences?.[threadKey] ?? EMPTY_THREAD_DOCUMENT_PREFERENCES;
      if (Equal.equals(update(stored), stored)) return;
      void save({
        transform: (current) => {
          if (signal?.aborted) return {};
          const preferences =
            current.threadDocumentPreferences?.[threadKey] ?? EMPTY_THREAD_DOCUMENT_PREFERENCES;
          const next = update(preferences);
          if (Equal.equals(next, preferences)) return {};
          const byKey = { ...current.threadDocumentPreferences };
          if (isThreadDocumentPreferencesEmpty(next)) delete byKey[threadKey];
          else byKey[threadKey] = next;
          return { threadDocumentPreferences: byKey };
        },
      });
    },
  );
}

export function useThreadDocumentsMenu({
  threadKey,
  threadRef,
  cwd,
  focused,
  proposedPlanLabel,
  onPreview,
}: {
  readonly threadKey: string;
  readonly threadRef: ScopedThreadRef | null;
  readonly cwd: string | null;
  readonly focused: boolean;
  readonly proposedPlanLabel: string;
  readonly onPreview: (document: ThreadDocument) => void;
}): AppBarMenuItem | null {
  const m = useMessages();
  const environmentId = threadRef?.environmentId ?? null;
  const appActive = useAppActive();
  const canReadFiles = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const { sourceAtom, documentsAtom } = useMemo(() => {
    const sourceAtom = Atom.make((get) =>
      threadKey === "" || threadRef === null
        ? null
        : deriveThreadDocumentSource(
            get(environmentThreadDetails.quietVisibleTurnItemsAtom(threadRef)),
            get(environmentThreadDetails.checkpointSummariesAtom(threadRef)),
            cwd,
          ),
    ).pipe(Atom.withEquality(Equal.equals));
    const documentsAtom = Atom.make((get) => {
      const result = get(mobilePreferencesAtom);
      if (threadRef === null || !AsyncResult.isSuccess(result) || result.waiting) return null;
      const source = get(sourceAtom);
      if (source === null) return null;
      const stored =
        result.value.threadDocumentPreferences?.[threadKey] ?? EMPTY_THREAD_DOCUMENT_PREFERENCES;
      const preferences = reconcileThreadDocumentPreferences(stored, source, cwd);
      const items = get(environmentThreadDetails.quietVisibleTurnItemsAtom(threadRef));
      return {
        stored,
        preferences,
        ...groupThreadDocuments(source.documents, preferences, cwd, items),
      };
    }).pipe(Atom.withEquality(Equal.equals));
    return { sourceAtom, documentsAtom };
  }, [cwd, threadKey, threadRef]);
  const documents = useAtomValue(documentsAtom);
  const update = useUpdateThreadDocumentPreferences(threadKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs persisted preferences and checks remote files for the focused thread
  useLayoutEffect(() => {
    if (!focused || !appActive || threadKey === "") return;
    const scope = new AbortController();
    let checked = false;
    let lastMigration:
      | { stored: ThreadDocumentPreferences; preferences: ThreadDocumentPreferences }
      | undefined;
    const unsubscribe = appAtomRegistry.subscribe(
      documentsAtom,
      (state) => {
        if (state === null) return;
        const source = appAtomRegistry.get(sourceAtom);
        if (source === null) return;
        const { stored, preferences } = state;
        if (stored !== preferences && !Equal.equals(lastMigration, { stored, preferences })) {
          lastMigration = { stored, preferences };
          update((current) => {
            const latest = appAtomRegistry.get(sourceAtom);
            return latest === null
              ? current
              : reconcileThreadDocumentPreferences(current, latest, cwd);
          }, scope.signal);
        }
        if (
          checked ||
          !canReadFiles ||
          environmentId === null ||
          cwd === null ||
          !readEnvironmentScope(environmentId, AuthFilesystemReadScope)
        )
          return;
        const paths = threadDocumentCheckPaths(state, preferences, cwd);
        if (paths.length === 0) return;
        checked = true;
        void executeAtomQuery(
          appAtomRegistry,
          projectEnvironment.threadDocumentFileStatus({ environmentId, input: { cwd, paths } }),
          { refresh: true, signal: scope.signal, reportFailure: false, reportDefect: false },
        ).then((result) => {
          if (result._tag !== "Success" || scope.signal.aborted) return;
          update((current) => {
            if (
              appAtomRegistry.get(sourceAtom) !== source ||
              !readEnvironmentScope(environmentId, AuthFilesystemReadScope)
            )
              return current;
            const effective = reconcileThreadDocumentPreferences(current, source, cwd);
            return Equal.equals(effective, preferences)
              ? applyThreadDocumentFileStatus(effective, result.value, cwd)
              : current;
          }, scope.signal);
        });
      },
      { immediate: true },
    );
    return () => {
      scope.abort();
      unsubscribe();
    };
  }, [
    appActive,
    canReadFiles,
    cwd,
    documentsAtom,
    environmentId,
    focused,
    sourceAtom,
    threadKey,
    update,
  ]);
  const preview = useStableCallback((menuAtom: typeof documentsAtom, id: string) => {
    if (menuAtom !== documentsAtom) return;
    const current = appAtomRegistry.get(documentsAtom);
    const document =
      current?.primary.find((entry) => entry.id === id) ??
      current?.more.find((entry) => entry.id === id);
    if (document !== undefined) onPreview(document);
  });
  const changeDocument = useStableCallback(
    (
      menuAtom: typeof documentsAtom,
      id: string,
      change: (
        preferences: ThreadDocumentPreferences,
        groups: ReturnType<typeof groupThreadDocuments>,
      ) => ThreadDocumentPreferences,
    ) => {
      if (menuAtom !== documentsAtom || threadRef === null) return;
      const source = appAtomRegistry.get(sourceAtom);
      if (source === null) return;
      const itemsAtom = environmentThreadDetails.quietVisibleTurnItemsAtom(threadRef);
      update((current) => {
        if (appAtomRegistry.get(sourceAtom) !== source) return current;
        const preferences = reconcileThreadDocumentPreferences(current, source, cwd);
        const groups = groupThreadDocuments(
          source.documents,
          preferences,
          cwd,
          appAtomRegistry.get(itemsAtom),
        );
        return groups.primary.some((document) => document.id === id) ||
          groups.more.some((document) => document.id === id)
          ? change(preferences, groups)
          : current;
      });
    },
  );
  if (documents === null || documents.primary.length === 0) return null;
  const { primary, more, preferences } = documents;

  const visible = [...primary, ...more];
  const moveBounds = threadDocumentMoveBounds(documents, preferences);
  const directories = threadDocumentDirectories(documents, cwd);
  const pinned = new Set(preferences.pinned);
  const id = `thread-documents:${threadKey}`;
  const setState = (
    document: ThreadDocument,
    state: Parameters<typeof setThreadDocumentState>[2],
  ) =>
    changeDocument(documentsAtom, document.id, (current) =>
      setThreadDocumentState(current, document.id, state, cwd),
    );
  const moveDocument = (document: ThreadDocument, move: ThreadDocumentMove) =>
    changeDocument(documentsAtom, document.id, (current, groups) =>
      moveThreadDocument(current, groups, document.id, move),
    );
  const title = (document: ThreadDocument) => document.title ?? proposedPlanLabel;
  const icon = (document: ThreadDocument) =>
    pinned.has(document.id)
      ? "pin"
      : document.kind === "plan"
        ? "list.bullet.indent"
        : document.kind === "attachment"
          ? "paperclip"
          : "doc.text";
  const previewItem = (document: ThreadDocument, prefix: string): AppBarMenuItem => ({
    id: `${prefix}:${document.id}`,
    title: title(document),
    icon: icon(document),
    subtitle: directories.get(document.id),
    onPress: () => preview(documentsAtom, document.id),
  });
  const actions = (document: ThreadDocument): AppBarMenuItem => {
    const itemId = `${id}:manage:${document.id}`;
    const isPinned = pinned.has(document.id);
    const bounds = moveBounds.get(document.id);
    const directory = directories.get(document.id);
    return {
      id: itemId,
      title: directory === undefined ? title(document) : `${title(document)} (${directory})`,
      icon: icon(document),
      items: [
        {
          id: `${itemId}:preview`,
          title: m(msg("Preview")),
          icon: "doc.text",
          onPress: () => preview(documentsAtom, document.id),
        },
        {
          id: `${itemId}:pin`,
          title: isPinned
            ? m(msg({ context: "verb, document action" })`Unpin`)
            : m(msg({ context: "verb, document action" })`Pin`),
          icon: isPinned ? "pin.slash" : "pin",
          onPress: () => setState(document, isPinned ? "normal" : "pinned"),
        },
        ...DOCUMENT_MOVES.map((move) => ({
          id: `${itemId}:${move.id}`,
          title: m(move.label),
          icon: move.icon,
          disabled: bounds?.[move.bound] !== true,
          onPress: () => moveDocument(document, move.id),
        })),
        {
          id: `${itemId}:remove`,
          title: m(msg("Remove from documents")),
          icon: "minus.circle",
          onPress: () => setState(document, "removed"),
        },
      ],
    };
  };
  return {
    id,
    title: `${m(msg("Documents"))} (${visible.length})`,
    icon: "doc.on.doc",
    items: [
      ...primary.map((document) => previewItem(document, `${id}:primary`)),
      ...(more.length > 0
        ? [
            {
              id: `${id}:more`,
              title: m(msg("More documents")),
              items: more.map((document) => previewItem(document, `${id}:more`)),
            },
          ]
        : []),
      {
        id: `${id}:manage`,
        title: m(msg("Manage documents")),
        icon: "slider.horizontal.3",
        items: visible.map(actions),
      },
    ],
  };
}
