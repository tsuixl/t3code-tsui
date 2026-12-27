import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  moveThreadDocument,
  setThreadDocumentState,
  threadDocumentDirectories,
  threadDocumentMoveBounds,
  type groupThreadDocuments,
  type ThreadDocument,
  type ThreadDocumentPreferences,
} from "@t3tools/client-runtime/state/thread-documents";
import { T3UIKit } from "app-t3uikit";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { Platform } from "nitro-ui-core";
import { useState } from "react";
import { renderRoot, View, ViewController } from "nitro-ui-renderer";

import { m, useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedRow } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { MenuOverlay } from "../../ui/MenuButton.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { updateThreadDocumentPreferences } from "./threadDocumentPreferences.ts";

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

interface DocumentList {
  readonly threadKey: string;
  readonly cwd: string | null;
  readonly documentsAtom: Atom.Atom<{
    readonly groups: ReturnType<typeof groupThreadDocuments>;
    readonly preferences: ThreadDocumentPreferences;
  }>;
  readonly signal: AbortSignal;
  readonly onOpen: (signal: AbortSignal) => void;
  readonly onPreview: (document: ThreadDocument) => void;
}

const targetAtom = Atom.make<
  | (DocumentList & {
      readonly close: (document?: ThreadDocument) => void;
    })
  | null
>(null).pipe(Atom.keepAlive);
let sheet: ViewController | undefined;
let native: T3UIKit | undefined;

export function openThreadDocumentsSheet(input: DocumentList): void {
  const { signal } = input;
  if (signal.aborted || appAtomRegistry.get(targetAtom) !== null) return;
  const uikit = (native ??= new T3UIKit());
  const check = new AbortController();
  let preview: ThreadDocument | undefined;
  let closing = false;
  const close = (document?: ThreadDocument) => {
    if (closing) return;
    closing = true;
    check.abort();
    preview = document;
    uikit.dismissSheet();
  };
  const abort = () => close();
  const target = { ...input, close };
  appAtomRegistry.set(targetAtom, target);
  signal.addEventListener("abort", abort, { once: true });
  if (sheet === undefined) {
    sheet = new ViewController();
    renderRoot(
      <RegistryContext.Provider value={appAtomRegistry}>
        <SheetContent />
      </RegistryContext.Provider>,
      sheet,
    );
  }
  uikit.presentSheet(
    sheet,
    m(msg("Documents")),
    "",
    () => {},
    () => {
      check.abort();
      signal.removeEventListener("abort", abort);
      if (appAtomRegistry.get(targetAtom) !== target) return;
      appAtomRegistry.set(targetAtom, null);
      if (preview !== undefined && !signal.aborted) input.onPreview(preview);
    },
  );
  input.onOpen(check.signal);
}

function SheetContent() {
  const target = useAtomValue(targetAtom);
  return target === null ? null : <DocumentOptions key={target.threadKey} {...target} />;
}

function DocumentOptions({
  threadKey,
  cwd,
  documentsAtom,
  signal,
  close,
}: Pick<DocumentList, "threadKey" | "cwd" | "documentsAtom" | "signal"> & {
  readonly close: (document?: ThreadDocument) => void;
}) {
  const theme = useTheme();
  const t = useMessages();
  const { groups, preferences } = useAtomValue(documentsAtom);
  const { primary, more } = groups;
  const [showMore, setShowMore] = useState(false);
  const pinned = new Set(preferences.pinned);
  const moveBounds = threadDocumentMoveBounds(groups, preferences);
  const directories = threadDocumentDirectories(groups, cwd);
  const setState = (id: string, state: Parameters<typeof setThreadDocumentState>[2]) => {
    updateThreadDocumentPreferences(
      threadKey,
      () => setThreadDocumentState(appAtomRegistry.get(documentsAtom).preferences, id, state, cwd),
      signal,
    );
  };
  const row = (document: ThreadDocument) => {
    const title = document.title ?? t(msg("Proposed plan"));
    const isPinned = pinned.has(document.id);
    const bounds = moveBounds.get(document.id);
    const directory = directories.get(document.id);
    const icon =
      document.kind === "plan"
        ? "list.bullet.indent"
        : document.kind === "attachment"
          ? "paperclip"
          : "doc.text";
    const actions = [
      { id: "preview", title: t(msg("Preview")), systemImage: "doc.text" },
      {
        id: "pin",
        title: isPinned
          ? t(msg({ context: "verb, document action" })`Unpin`)
          : t(msg({ context: "verb, document action" })`Pin`),
        systemImage: isPinned ? "pin.slash" : "pin",
      },
      ...DOCUMENT_MOVES.map((move) => ({
        id: move.id,
        title: t(move.label),
        systemImage: move.icon,
        disabled: bounds?.[move.bound] !== true,
      })),
      {
        id: "remove",
        title: t(msg("Remove from documents")),
        systemImage: "minus.circle",
      },
    ];
    return (
      <View key={document.id} layout={{ flexDirection: "row", alignItems: "center" }}>
        <View layout={{ flex: 1 }}>
          <GroupedRow
            title={title}
            subtitle={directory}
            subtitleLines={0}
            icon={isPinned ? "pin" : icon}
            onPress={() => close(document)}
          />
        </View>
        <View layout={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}>
          <Icon name="ellipsis" size={18} color={theme.icon} />
          <MenuOverlay
            accessibilityTitle={t(msg`Actions for ${{ title }}`)}
            items={actions.map((action) => ({ ...action, group: "", on: false }))}
            onSelect={(action) => {
              if (action === "preview") close(document);
              else if (action === "pin") setState(document.id, isPinned ? "normal" : "pinned");
              else if (action === "remove") {
                setState(document.id, "removed");
                if (appAtomRegistry.get(documentsAtom).groups.primary.length === 0) close();
              } else {
                const move = DOCUMENT_MOVES.find((entry) => entry.id === action);
                if (move === undefined) return;
                updateThreadDocumentPreferences(
                  threadKey,
                  () => {
                    const { groups, preferences } = appAtomRegistry.get(documentsAtom);
                    return moveThreadDocument(preferences, groups, document.id, move.id);
                  },
                  signal,
                );
              }
            }}
          />
        </View>
      </View>
    );
  };
  return (
    <View layout={{ flex: 1 }} style={{ background: theme.sheet }}>
      {Platform.OS === "android" ? (
        <View layout={{ alignItems: "flex-end", paddingRight: 20 }}>
          <Button label={t(msg("Close"))} compact tone="text" onPress={() => close()} />
        </View>
      ) : null}
      <ScrollPage lazy paddingHorizontal={12} paddingBottom={24}>
        {primary.map((document) => row(document))}
        {more.length > 0 ? (
          <GroupedRow
            key="more"
            title={`${t(msg("More documents"))} (${more.length})`}
            icon={showMore ? "chevron.up" : "chevron.down"}
            onPress={() => setShowMore(!showMore)}
          />
        ) : null}
        {showMore ? more.map((document) => row(document)) : null}
      </ScrollPage>
    </View>
  );
}
