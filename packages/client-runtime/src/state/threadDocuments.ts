import type { PlanId, RunId } from "@t3tools/contracts/baseSchemas";
import {
  ChatAttachmentId,
  type ChatAttachment,
  type ChatFileAttachment,
} from "@t3tools/contracts/chatAttachment";
import {
  isAbsolutePath,
  isNetworkPath,
  isPosixAbsolutePath,
  isWindowsAbsolutePath,
  stripSlashPrefixedWindowsDrive,
  workspaceRelativeFilePath,
} from "@t3tools/shared/path";
import { proposedPlanTitle } from "@t3tools/shared/proposedPlanText";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

import type { ThreadStructureTurnItem, ThreadStructureVisibleTurnItem } from "./models.ts";
import type { ThreadCheckpointSummary } from "./threadCheckpoints.ts";
import { repositoryFilePath } from "./threadRepositories.ts";

export type ThreadDocument =
  | {
      readonly kind: "plan";
      readonly id: string;
      readonly markdown: string;
      readonly title: string | null;
      readonly updatedAt: string;
    }
  | {
      readonly kind: "file";
      readonly id: string;
      readonly path: string;
      readonly title: string;
      readonly updatedAt: string | null;
    }
  | {
      readonly kind: "attachment";
      readonly id: string;
      readonly title: string;
      readonly attachment: ChatFileAttachment;
      readonly updatedAt: string | null;
    };

const ThreadDocumentPreferenceFields = Schema.Struct({
  pinned: Schema.Array(Schema.String),
  removed: Schema.Array(Schema.String),
  added: Schema.Array(Schema.String),
  order: Schema.optionalKey(Schema.Array(Schema.String)),
  missing: Schema.optionalKey(Schema.Array(Schema.String)),
  fileChangeCursor: Schema.optionalKey(
    Schema.Struct({ at: Schema.Finite, keys: Schema.Array(Schema.String) }),
  ),
});

const LegacyThreadDocumentPreferences = Schema.Struct({
  pinned: Schema.Array(Schema.String),
  hidden: Schema.Array(Schema.String),
});

const StoredThreadDocumentPreferences = Schema.Union([
  ThreadDocumentPreferenceFields,
  LegacyThreadDocumentPreferences,
]);

export const ThreadDocumentPreferences = StoredThreadDocumentPreferences.pipe(
  Schema.decodeTo<typeof ThreadDocumentPreferenceFields, typeof StoredThreadDocumentPreferences>(
    ThreadDocumentPreferenceFields,
    SchemaTransformation.transform({
      decode: (stored) =>
        "removed" in stored ? stored : { pinned: stored.pinned, removed: stored.hidden, added: [] },
      encode: (preferences) => preferences,
    }),
  ),
);
export type ThreadDocumentPreferences = typeof ThreadDocumentPreferences.Type;

export const decodeThreadDocumentPreferencesByKey = Schema.decodeUnknownOption(
  Schema.Record(Schema.String, ThreadDocumentPreferences),
);

export const EMPTY_THREAD_DOCUMENT_PREFERENCES: ThreadDocumentPreferences = {
  pinned: [],
  removed: [],
  added: [],
};

export function isThreadDocumentPreferencesEmpty(preferences: ThreadDocumentPreferences): boolean {
  return (
    preferences.pinned.length === 0 &&
    preferences.removed.length === 0 &&
    preferences.added.length === 0 &&
    !preferences.order?.length &&
    !preferences.missing?.length &&
    preferences.fileChangeCursor === undefined
  );
}

const PRIMARY_THREAD_DOCUMENT_LIMIT = 5;
const ATTACHMENT_PREFIX = "attachment:";
const MARKDOWN_PREFIX = "markdown:";
const FILE_PREFIX = "file:";
const isAttachmentId = Schema.is(ChatAttachmentId);

export type ThreadDocumentMove = "first" | "up" | "down" | "last";

export function setThreadDocumentState(
  preferences: ThreadDocumentPreferences,
  id: string,
  state: "pinned" | "normal" | "removed",
  cwd: string | null = null,
): ThreadDocumentPreferences {
  const pinned = preferences.pinned.filter((pinnedId) => pinnedId !== id);
  const removed = preferences.removed.filter((removedId) => removedId !== id);
  const markdown = id.startsWith(MARKDOWN_PREFIX);
  const external =
    (markdown || id.startsWith(FILE_PREFIX)) &&
    isAbsolutePath(id.slice(markdown ? MARKDOWN_PREFIX.length : FILE_PREFIX.length));
  const canCollectAutomatically = (markdown && !external) || id.startsWith("plan:");
  const current =
    state === "removed" && external
      ? withThreadDocumentMissing(
          preferences,
          preferences.missing?.filter((path) => addedDocumentId(path, cwd) !== id),
        )
      : preferences;
  const { order: savedOrder, ...rest } = current;
  let order = savedOrder;
  if (state !== "normal") {
    order = order?.filter((orderedId) => orderedId !== id);
  } else if (
    pinned.length !== preferences.pinned.length &&
    removed.length === preferences.removed.length
  ) {
    const firstAdded = preferences.added[0];
    if (
      order !== undefined ||
      firstAdded === undefined ||
      addedDocumentId(firstAdded, cwd) !== id
    ) {
      order = [id, ...(order?.filter((orderedId) => orderedId !== id) ?? [])];
    }
  }
  return {
    ...rest,
    pinned: state === "pinned" ? [id, ...pinned] : pinned,
    removed: state === "removed" && canCollectAutomatically ? [...removed, id] : removed,
    added:
      state === "removed" ? withoutAddedDocument(preferences.added, id, cwd) : preferences.added,
    ...(order?.length ? { order } : {}),
  };
}

export function addThreadDocumentFile(
  preferences: ThreadDocumentPreferences,
  path: string,
  cwd: string | null,
): ThreadDocumentPreferences {
  const normalized = threadDocumentFilePath(path, cwd);
  if (normalized === null) return preferences;
  const id = threadDocumentFileId(normalized, isWindowsWorkspace(cwd));
  const missing = preferences.missing?.filter((path) => addedDocumentId(path, cwd) !== id);
  const current = withThreadDocumentMissing(preferences, missing);
  return addThreadDocument(current, id, normalized, (token) => addedDocumentId(token, cwd) === id);
}

export function addThreadDocumentAttachment(
  preferences: ThreadDocumentPreferences,
  attachmentId: string,
): ThreadDocumentPreferences {
  if (!isAttachmentId(attachmentId)) return preferences;
  const id = `${ATTACHMENT_PREFIX}${attachmentId}`;
  return addThreadDocument(preferences, id, id, (token) => token === id);
}

function addThreadDocument(
  preferences: ThreadDocumentPreferences,
  id: string,
  token: string,
  matches: (added: string) => boolean,
): ThreadDocumentPreferences {
  const removed = preferences.removed.filter((removedId) => removedId !== id);
  const index = preferences.added.findIndex(matches);
  if (index !== -1 && removed.length === preferences.removed.length) {
    const added = preferences.added.flatMap((existing, position) => {
      if (position === index) return [token];
      return matches(existing) ? [] : [existing];
    });
    return preferences.added[index] === token && added.length === preferences.added.length
      ? preferences
      : { ...preferences, added };
  }

  const order = preferences.order;
  return {
    ...preferences,
    removed,
    added: [token, ...preferences.added.filter((existing) => !matches(existing))],
    ...(order !== undefined && !preferences.pinned.includes(id)
      ? { order: [id, ...order.filter((orderedId) => orderedId !== id)] }
      : {}),
  };
}

export function threadDocumentPlanId(planId: string): string {
  return `plan:${planId}`;
}

export function groupThreadDocuments(
  documents: readonly ThreadDocument[],
  preferences: ThreadDocumentPreferences,
  cwd: string | null = null,
  items?: readonly ThreadStructureVisibleTurnItem[],
): {
  primary: readonly ThreadDocument[];
  more: readonly ThreadDocument[];
} {
  const windows = isWindowsWorkspace(cwd);
  const removedIds = new Set(preferences.removed);
  for (const path of preferences.missing ?? []) {
    const id = addedDocumentId(path, cwd);
    if (id !== null) removedIds.add(id);
  }
  const remaining = new Map<string, ThreadDocument>();
  for (const document of documents) {
    if (
      document.kind !== "attachment" &&
      !removedIds.has(document.id) &&
      !remaining.has(document.id)
    ) {
      remaining.set(document.id, document);
    }
  }

  const addedIds = new Set<string>();
  const pendingAttachments = new Set<string>();
  for (const path of preferences.added) {
    if (path.startsWith(ATTACHMENT_PREFIX)) {
      if (!removedIds.has(path)) {
        addedIds.add(path);
        pendingAttachments.add(path);
      }
      continue;
    }
    const normalized = storedDocumentPath(path, cwd);
    if (normalized === null) continue;
    const id = threadDocumentFileId(normalized, windows);
    if (removedIds.has(id)) continue;
    addedIds.add(id);
    if (!remaining.has(id)) remaining.set(id, fileDocument(id, normalized, null));
  }
  if (items !== undefined && pendingAttachments.size > 0) {
    for (const { item, visibility } of items) {
      if (
        visibility !== "local" ||
        (item.type !== "user_message" && item.type !== "assistant_message")
      ) {
        continue;
      }
      for (const attachment of item.attachments ?? []) {
        if (!isFileAttachment(attachment)) continue;
        const id = `${ATTACHMENT_PREFIX}${attachment.id}`;
        if (!pendingAttachments.delete(id)) continue;
        const at =
          item.type === "user_message" ? item.updatedAt : (item.completedAt ?? item.startedAt);
        remaining.set(id, {
          kind: "attachment",
          id,
          title: attachment.name,
          attachment,
          updatedAt: at === null ? null : DateTime.formatIso(at),
        });
      }
      if (pendingAttachments.size === 0) break;
    }
  }

  const ordered: ThreadDocument[] = [];
  function take(id: string) {
    const document = remaining.get(id);
    if (document === undefined) return;
    ordered.push(document);
    remaining.delete(id);
  }
  for (const id of preferences.pinned) take(id);
  for (const id of preferences.order ?? []) take(id);
  for (const id of addedIds) take(id);
  for (const document of remaining.values()) ordered.push(document);

  return {
    primary: ordered.slice(0, PRIMARY_THREAD_DOCUMENT_LIMIT),
    more: ordered.slice(PRIMARY_THREAD_DOCUMENT_LIMIT),
  };
}

type ThreadDocumentGroups = ReturnType<typeof groupThreadDocuments>;
type ThreadDocumentGroup = "pinned" | "normal";

export function threadDocumentCheckPaths(
  groups: ThreadDocumentGroups,
  preferences: ThreadDocumentPreferences,
  cwd: string | null,
): readonly string[] {
  const windows = isWindowsWorkspace(cwd);
  const tracked = trackedThreadDocumentIds(preferences, cwd);
  const paths = new Map<string, string>();
  function collect(candidate: string) {
    const path = storedDocumentPath(candidate, cwd);
    if (path === null) return;
    const id = threadDocumentFileId(path, windows);
    if (isAbsolutePath(path) && !tracked.has(id)) return;
    if (!paths.has(id)) paths.set(id, path);
  }

  for (const documents of [groups.primary, groups.more]) {
    for (const document of documents) {
      if (document.kind === "file") collect(document.path);
    }
  }
  for (const path of preferences.missing ?? []) collect(path);
  for (const id of preferences.removed) {
    if (id.startsWith(MARKDOWN_PREFIX)) {
      const path = id.slice(MARKDOWN_PREFIX.length);
      if (isAutomaticMarkdownPath(path)) collect(path);
    }
  }
  return [...paths.values()];
}

export function threadDocumentDirectories(
  groups: ThreadDocumentGroups,
  cwd: string | null,
): ReadonlyMap<string, string> {
  const windows = isWindowsWorkspace(cwd);
  const seen = new Set<string>();
  const firstByName = new Map<string, ThreadDocument>();
  const directories = new Map<string, string>();
  function label(document: ThreadDocument) {
    if (document.kind !== "file") return;
    directories.set(
      document.id,
      document.path.slice(0, document.path.lastIndexOf("/") + 1) || "./",
    );
  }

  for (const documents of [groups.primary, groups.more]) {
    for (const document of documents) {
      if (document.kind === "plan" || seen.has(document.id)) continue;
      seen.add(document.id);
      const key = windows ? document.title.toLowerCase() : document.title;
      const first = firstByName.get(key);
      if (first === undefined) {
        firstByName.set(key, document);
      } else {
        label(first);
        label(document);
      }
    }
  }
  return directories;
}

function forEachVisibleThreadDocument(
  groups: ThreadDocumentGroups,
  preferences: ThreadDocumentPreferences,
  visit: (id: string, group: ThreadDocumentGroup) => void,
) {
  const pinnedIds = new Set(preferences.pinned);
  const seen = new Set(preferences.removed);
  for (const documents of [groups.primary, groups.more]) {
    for (const { id } of documents) {
      if (seen.has(id)) continue;
      seen.add(id);
      visit(id, pinnedIds.has(id) ? "pinned" : "normal");
    }
  }
}

export function threadDocumentMoveBounds(
  groups: ThreadDocumentGroups,
  preferences: ThreadDocumentPreferences,
): ReadonlyMap<string, { readonly canMoveUp: boolean; readonly canMoveDown: boolean }> {
  const bounds = new Map<string, { canMoveUp: boolean; canMoveDown: boolean }>();
  const previous: Partial<Record<ThreadDocumentGroup, { canMoveDown: boolean }>> = {};
  forEachVisibleThreadDocument(groups, preferences, (id, group) => {
    const last = previous[group];
    const entry = { canMoveUp: last !== undefined, canMoveDown: false };
    if (last !== undefined) last.canMoveDown = true;
    bounds.set(id, entry);
    previous[group] = entry;
  });
  return bounds;
}

export function moveThreadDocument(
  preferences: ThreadDocumentPreferences,
  groups: ThreadDocumentGroups,
  id: string,
  move: ThreadDocumentMove,
): ThreadDocumentPreferences {
  const visible: Record<ThreadDocumentGroup, string[]> = { pinned: [], normal: [] };
  forEachVisibleThreadDocument(groups, preferences, (id, group) => visible[group].push(id));
  const pinnedIndex = visible.pinned.indexOf(id);
  const isPinned = pinnedIndex !== -1;
  const ids = isPinned ? visible.pinned : visible.normal;
  const index = isPinned ? pinnedIndex : ids.indexOf(id);
  if (index === -1) return preferences;
  const targetIndex = { first: 0, up: index - 1, down: index + 1, last: ids.length - 1 }[move];
  const target = ids[targetIndex];
  if (target === undefined || targetIndex === index) return preferences;

  const saved = isPinned ? preferences.pinned : (preferences.order ?? []);
  const excluded = new Set(
    isPinned ? preferences.removed : [...preferences.removed, ...preferences.pinned],
  );
  // An older page can still contain saved documents. Move relative to the visible target.
  const order = [...new Set([...saved, ...ids])].filter(
    (orderedId) => orderedId !== id && !excluded.has(orderedId),
  );
  order.splice(order.indexOf(target) + (targetIndex > index ? 1 : 0), 0, id);
  return isPinned ? { ...preferences, pinned: order } : { ...preferences, order };
}

function isFileAttachment(attachment: ChatAttachment): attachment is ChatFileAttachment {
  return attachment.type === "file";
}

type ProposedPlanItem = Extract<ThreadStructureTurnItem, { type: "proposed_plan" }>;

const WRITE_OPERATIONS = new Set([
  "add",
  "added",
  "create",
  "edit",
  "modify",
  "modified",
  "update",
  "write",
]);
const DELETE_OPERATIONS = new Set(["delete", "deleted", "remove", "removed"]);
const MOVE_OPERATIONS = new Set(["move", "rename", "renamed"]);
const ADD_OPERATIONS = new Set(["add", "added", "create"]);
const PATH_PREFIX = /^(?:[/\\]|~[/\\]|[a-z][a-z0-9+.-]*:)/i;
const WINDOWS_DEVICE_PATH = /^[/\\]{2}[?.][/\\]/;
const WINDOWS_DEVICE_NAME = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?: *\.|$)/i;

function windowsHostPath(path: string): string {
  return stripSlashPrefixedWindowsDrive(path).replaceAll("/", "\\");
}

function isWindowsWorkspace(cwd: string | null): boolean {
  return cwd !== null && isWindowsAbsolutePath(windowsHostPath(cwd));
}

function hasFileLeaf(path: string): boolean {
  const leaf = path.slice(path.lastIndexOf("/") + 1);
  return leaf.trim() !== "" && leaf !== "." && leaf !== "..";
}

function normalizedPathSegments(path: string, windows: boolean): string | null {
  if (path.includes("\0")) return null;
  const segments: string[] = [];
  for (const segment of path.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (segments.pop() === undefined) return null;
      continue;
    }
    if (
      windows &&
      (/[\x01-\x1f:<>"|?*]|[. ]$/.test(segment) || WINDOWS_DEVICE_NAME.test(segment))
    ) {
      return null;
    }
    segments.push(segment);
  }
  return segments.join("/");
}

function relativePath(path: string, windows: boolean): string | null {
  if (PATH_PREFIX.test(path)) return null;
  const candidate = windows ? path.replaceAll("\\", "/") : path;
  if (!hasFileLeaf(candidate)) return null;
  const normalized = normalizedPathSegments(candidate, windows);
  return normalized && !PATH_PREFIX.test(normalized) ? normalized : null;
}

function normalizedLocalAbsolutePath(path: string, windows: boolean): string | null {
  if (isNetworkPath(path)) return null;
  const prefix = windows ? /^[a-z]:\//i.exec(path)?.[0] : isPosixAbsolutePath(path) ? "/" : null;
  if (!prefix) return null;
  const segments = normalizedPathSegments(path.slice(prefix.length), windows);
  if (segments === null) return null;
  const normalized = prefix + segments;
  return windows || isPosixAbsolutePath(normalized) ? normalized : null;
}

function normalizeWorkspaceFilePath(
  candidate: string,
  root: string | null,
  windows: boolean,
): string | null {
  const relative = isAbsolutePath(candidate)
    ? workspaceRelativeFilePath(candidate, root)
    : candidate;
  return relative === null ? null : relativePath(relative, windows);
}

export function threadDocumentFilePath(path: string, cwd: string | null): string | null {
  const windows = isWindowsWorkspace(cwd);
  const relative = relativePath(path, windows);
  if (relative !== null || cwd === null) return relative;

  const candidate = windows ? stripSlashPrefixedWindowsDrive(path).replaceAll("\\", "/") : path;
  if (!hasFileLeaf(candidate)) return null;
  const absoluteInput = isAbsolutePath(candidate);
  if (!absoluteInput && PATH_PREFIX.test(candidate)) return null;
  const root = normalizedLocalAbsolutePath(
    windows ? stripSlashPrefixedWindowsDrive(cwd).replaceAll("\\", "/") : cwd,
    windows,
  );
  if (root === null) return null;
  const absolute = normalizedLocalAbsolutePath(
    absoluteInput ? candidate : `${root.replace(/\/$/, "")}/${candidate}`,
    windows,
  );
  if (absolute === null) return null;
  const inside = workspaceRelativeFilePath(absolute, root);
  return inside === null ? absolute : relativePath(inside, windows);
}

function storedDocumentPath(path: string, cwd: string | null): string | null {
  // Only a new selection may turn an escaping relative path into an external file.
  return isAbsolutePath(path)
    ? threadDocumentFilePath(path, cwd)
    : relativePath(path, isWindowsWorkspace(cwd));
}

function isMarkdownFile(path: string): boolean {
  return path.toLowerCase().endsWith(".md");
}

function isAutomaticMarkdownPath(path: string): boolean {
  return isMarkdownFile(path) && !isAbsolutePath(path);
}

function threadDocumentFileId(path: string, windows: boolean): string {
  return `${isMarkdownFile(path) ? MARKDOWN_PREFIX : FILE_PREFIX}${windows ? path.toLowerCase() : path}`;
}

function addedDocumentId(token: string, cwd: string | null): string | null {
  if (token.startsWith(ATTACHMENT_PREFIX)) return token;
  const path = storedDocumentPath(token, cwd);
  return path === null ? null : threadDocumentFileId(path, isWindowsWorkspace(cwd));
}

function withoutAddedDocument(added: readonly string[], id: string, cwd: string | null) {
  return added.filter((token) => addedDocumentId(token, cwd) !== id);
}

function trackedThreadDocumentIds(preferences: ThreadDocumentPreferences, cwd: string | null) {
  return new Set(
    [...preferences.added, ...(preferences.missing ?? [])].map((path) =>
      addedDocumentId(path, cwd),
    ),
  );
}

function fileDocument(id: string, path: string, updatedAt: string | null): ThreadDocument {
  return {
    kind: "file",
    id,
    path,
    title: path.slice(path.lastIndexOf("/") + 1),
    updatedAt,
  };
}

interface DocumentPath {
  readonly id: string;
  readonly path: string;
}

type DocumentFileChange =
  | { readonly kind: "delete"; readonly file: DocumentPath }
  | {
      readonly kind: "write";
      readonly file: DocumentPath;
      readonly from?: DocumentPath;
      readonly creates?: true;
    };

function caseOnlyRename(added: DocumentPath, deleted: DocumentPath | undefined) {
  return deleted !== undefined && deleted.id === added.id && deleted.path !== added.path
    ? deleted
    : undefined;
}

function mergeToolCaseOnlyRenames(changes: readonly DocumentFileChange[]) {
  const deletes = new Map<string, DocumentPath | null>();
  const additions = new Map<string, DocumentPath | null>();
  for (const change of changes) {
    const { file } = change;
    const paths = change.kind === "delete" ? deletes : change.creates ? additions : undefined;
    if (paths !== undefined) paths.set(file.id, paths.has(file.id) ? null : file);
  }
  return changes.flatMap((change): readonly DocumentFileChange[] => {
    const { file } = change;
    if (change.kind === "delete") {
      const added = additions.get(file.id);
      return added && caseOnlyRename(added, deletes.get(file.id) ?? undefined) ? [] : [change];
    }
    const from =
      change.creates && additions.get(file.id) === file
        ? caseOnlyRename(file, deletes.get(file.id) ?? undefined)
        : undefined;
    return [from === undefined ? change : { kind: "write", file, from }];
  });
}

interface DocumentFileEvent {
  readonly at: number;
  readonly key: string;
  readonly ordinal: number;
  readonly source: "tool" | "checkpoint";
  readonly changes: readonly DocumentFileChange[];
}

interface ToolPathChange {
  readonly at: number;
  readonly ordinal: number;
  readonly deleted: boolean;
}

export interface ThreadDocumentSource {
  readonly documents: readonly ThreadDocument[];
  readonly fileEvents: readonly DocumentFileEvent[];
}

export function deriveThreadDocumentSource(
  items: readonly ThreadStructureVisibleTurnItem[],
  summaries: readonly ThreadCheckpointSummary[],
  cwd: string | null,
): ThreadDocumentSource {
  const windows = isWindowsWorkspace(cwd);
  const root = windows && cwd !== null ? windowsHostPath(cwd) : cwd;
  const plans = new Map<PlanId, ProposedPlanItem>();
  const fileEvents: DocumentFileEvent[] = [];
  const toolPathsByRun = new Map<RunId, Map<string, ToolPathChange>>();

  function documentPath(path: string): DocumentPath | null {
    const candidate = windows ? windowsHostPath(path) : path;
    if (
      isNetworkPath(candidate) &&
      (!root || !isNetworkPath(root) || WINDOWS_DEVICE_PATH.test(candidate))
    )
      return null;
    const normalized = normalizeWorkspaceFilePath(candidate, root, windows);
    if (normalized !== null) {
      return { id: threadDocumentFileId(normalized, windows), path: normalized };
    }
    const external = threadDocumentFilePath(path, cwd);
    return external !== null && isAbsolutePath(external)
      ? { id: threadDocumentFileId(external, windows), path: external }
      : null;
  }

  for (const { item, visibility } of items) {
    if (visibility !== "local") continue;
    if (item.type === "proposed_plan" && item.markdown.trim()) {
      const previous = plans.get(item.planId);
      if (
        !previous ||
        DateTime.toEpochMillis(previous.updatedAt) <= DateTime.toEpochMillis(item.updatedAt)
      ) {
        plans.set(item.planId, item);
      }
    }
    if (
      item.type !== "file_change" ||
      item.status !== "completed" ||
      item.toolNonExecutionKind !== undefined
    )
      continue;

    const recordedChanges: DocumentFileChange[] = [];
    function recordToolChange(kind: string, path: string, oldPath?: string) {
      const file = documentPath(path);
      if (DELETE_OPERATIONS.has(kind)) {
        if (file !== null) recordedChanges.push({ kind: "delete", file });
      } else if (WRITE_OPERATIONS.has(kind) || MOVE_OPERATIONS.has(kind)) {
        const from = oldPath === undefined ? null : documentPath(oldPath);
        if (file !== null) {
          recordedChanges.push({
            kind: "write",
            file,
            ...(from !== null ? { from } : ADD_OPERATIONS.has(kind) ? { creates: true } : {}),
          });
        } else if (from !== null) {
          recordedChanges.push({ kind: "delete", file: from });
        }
      }
    }
    if (item.changes?.length) {
      for (const { operation, oldPath, path } of item.changes) {
        recordToolChange(operation.toLowerCase(), path, oldPath);
      }
    } else {
      // The single-path format identifies the moved-away file.
      recordToolChange(
        item.operation === "move" ? "delete" : (item.operation ?? "write"),
        item.fileName,
      );
    }
    if (recordedChanges.length === 0) continue;
    const changes =
      windows && item.changes?.length && recordedChanges.length > 1
        ? mergeToolCaseOnlyRenames(recordedChanges)
        : recordedChanges;

    const at = DateTime.toEpochMillis(item.updatedAt);
    if (item.runId !== null) {
      const paths = toolPathsByRun.get(item.runId) ?? new Map<string, ToolPathChange>();
      toolPathsByRun.set(item.runId, paths);
      function recordPath(id: string, deleted: boolean) {
        const previous = paths.get(id);
        if (
          previous === undefined ||
          previous.at < at ||
          (previous.at === at && previous.ordinal <= item.ordinal)
        ) {
          paths.set(id, { at, ordinal: item.ordinal, deleted });
        }
      }
      for (const change of changes) {
        if (change.kind === "write" && change.from !== undefined) recordPath(change.from.id, true);
        recordPath(change.file.id, change.kind === "delete");
      }
    }
    fileEvents.push({
      at,
      key: `tool:${item.id}`,
      ordinal: item.ordinal,
      source: "tool",
      changes,
    });
  }

  for (const summary of summaries) {
    if (summary.status === "stale") continue;
    const at = Date.parse(summary.completedAt);
    if (!Number.isFinite(at)) continue;
    const paths = toolPathsByRun.get(summary.runId);
    const checkpointFiles = new Map<
      string,
      { deleted?: DocumentPath; added?: DocumentPath; written?: DocumentPath }
    >();
    function recordCheckpointFile(path: string, kind: string) {
      const operation = kind.toLowerCase();
      const deleted = DELETE_OPERATIONS.has(operation);
      if (!deleted && !WRITE_OPERATIONS.has(operation) && !MOVE_OPERATIONS.has(operation)) {
        return;
      }
      const file = documentPath(path);
      if (file === null) return;
      let changes = checkpointFiles.get(file.id);
      if (changes === undefined) checkpointFiles.set(file.id, (changes = {}));
      if (deleted) changes.deleted ??= file;
      else if (ADD_OPERATIONS.has(operation)) changes.added ??= file;
      else changes.written ??= file;
    }
    if (summary.status === "ready") {
      for (const { path, kind } of summary.files) recordCheckpointFile(path, kind);
    }
    // A workspace without its own Git snapshot can still have ready repository checkpoints.
    for (const repository of summary.repositories ?? []) {
      const folder =
        root === null
          ? repository.relativePath
          : workspaceRelativeFilePath(
              windows ? windowsHostPath(repository.cwd) : repository.cwd,
              root,
            );
      if (folder == null) continue;
      for (const file of repository.files) {
        const path = relativePath(file.path, windows);
        if (path !== null) recordCheckpointFile(repositoryFilePath(folder, path), file.kind);
      }
    }
    const changes: DocumentFileChange[] = [];
    for (const [id, { deleted, added, written }] of checkpointFiles) {
      const tool = paths?.get(id);
      // A net diff can repeat a tool operation or list a file the tool moved away.
      if (tool !== undefined && !(deleted !== undefined && added !== undefined)) {
        if (deleted === undefined && added === undefined) continue;
        if (tool.at >= at || tool.deleted === (deleted !== undefined)) continue;
      }
      const from = added === undefined ? undefined : caseOnlyRename(added, deleted);
      if (from !== undefined && added !== undefined) {
        changes.push({ kind: "write", file: added, from });
      } else {
        if (deleted !== undefined) changes.push({ kind: "delete", file: deleted });
        if (added !== undefined) changes.push({ kind: "write", file: added, creates: true });
        else if (deleted === undefined && written !== undefined) {
          changes.push({ kind: "write", file: written });
        }
      }
    }
    if (changes.length > 0) {
      fileEvents.push({
        at,
        key: JSON.stringify([
          "checkpoint",
          summary.runId,
          summary.checkpointId ?? summary.checkpointRef,
        ]),
        ordinal: summary.checkpointTurnCount,
        source: "checkpoint",
        changes,
      });
    }
  }

  fileEvents.sort(
    (left, right) =>
      left.at - right.at ||
      Number(left.source === "tool") - Number(right.source === "tool") ||
      left.ordinal - right.ordinal,
  );
  const documents: { document: ThreadDocument; at: number }[] = [];
  for (const item of plans.values()) {
    documents.push({
      at: DateTime.toEpochMillis(item.updatedAt),
      document: {
        kind: "plan",
        id: threadDocumentPlanId(item.planId),
        markdown: item.markdown,
        title: proposedPlanTitle(item.markdown),
        updatedAt: DateTime.formatIso(item.updatedAt),
      },
    });
  }
  const files = new Map<string, { path: string; at: number }>();
  for (const { at, changes } of fileEvents) {
    for (const change of changes) {
      const { id, path } = change.file;
      if (change.kind === "delete") files.delete(id);
      else {
        if (change.from !== undefined && change.from.id !== id) files.delete(change.from.id);
        if (isAutomaticMarkdownPath(path)) files.set(id, { path, at });
      }
    }
  }
  for (const [id, { path, at }] of files) {
    documents.push({
      at,
      document: fileDocument(id, path, DateTime.formatIso(DateTime.makeUnsafe(at))),
    });
  }
  return {
    documents: documents.sort((left, right) => right.at - left.at).map(({ document }) => document),
    fileEvents,
  };
}

export function deriveThreadDocuments(
  items: readonly ThreadStructureVisibleTurnItem[],
  summaries: readonly ThreadCheckpointSummary[],
  cwd: string | null,
): readonly ThreadDocument[] {
  return deriveThreadDocumentSource(items, summaries, cwd).documents;
}

function checkpointChangeMark(kind: string, id: string, from?: DocumentPath, path?: string) {
  const value = JSON.stringify([kind, id, from?.id, from?.path, path]);
  let forward = 0x811c9dc5;
  let reverse = 0x9dc5811c;
  for (let index = 0; index < value.length; index++) {
    forward = Math.imul(forward ^ value.charCodeAt(index), 0x01000193);
    reverse = Math.imul(reverse ^ value.charCodeAt(value.length - index - 1), 0x01000193);
  }
  return `${(forward >>> 0).toString(16).padStart(8, "0")}${(reverse >>> 0).toString(16).padStart(8, "0")}`;
}

function readThreadDocumentCursorKeys(keys: readonly string[] | undefined) {
  const toolKeys = new Set<string>();
  const checkpoints = new Map<string, Set<string>>();
  function addMarks(key: string, marks: readonly string[]) {
    const existing = checkpoints.get(key) ?? new Set<string>();
    for (const mark of marks) existing.add(mark);
    checkpoints.set(key, existing);
  }
  for (const key of keys ?? []) {
    if (key.startsWith('["checkpoint",')) {
      const compact = /^(.*\])#([\da-f.]+)$/.exec(key);
      if (compact?.[1] !== undefined && compact[2] !== undefined) {
        addMarks(compact[1], compact[2].split("."));
        continue;
      }
      // Earlier cursors stored one checkpoint key per path and operation.
      try {
        const parts: unknown = JSON.parse(key);
        if (Array.isArray(parts) && parts.length === 5) {
          const [source, runId, checkpointId, id, kind] = parts;
          if (typeof id === "string" && (kind === "delete" || kind === "write")) {
            addMarks(JSON.stringify([source, runId, checkpointId]), [
              checkpointChangeMark(kind, id),
            ]);
            continue;
          }
        }
      } catch {
        // Preserve opaque keys in the cursor until its timestamp advances.
      }
    }
    toolKeys.add(key);
  }
  return { toolKeys, checkpoints };
}

export function reconcileThreadDocumentPreferences(
  current: ThreadDocumentPreferences,
  source: ThreadDocumentSource,
  cwd: string | null,
): ThreadDocumentPreferences {
  if (source.fileEvents.length === 0) return current;
  const cursor = current.fileChangeCursor;
  let at = cursor?.at ?? -Infinity;
  const { toolKeys, checkpoints } = readThreadDocumentCursorKeys(cursor?.keys);
  const tracked = trackedThreadDocumentIds(current, cwd);
  const changes: DocumentFileChange[] = [];

  function affectsPreferences(change: DocumentFileChange): boolean {
    // An edit in history cannot overturn a workspace check that found the file missing.
    return (
      change.kind === "delete" ||
      change.from !== undefined ||
      (change.creates === true &&
        (isAutomaticMarkdownPath(change.file.path) || tracked.has(change.file.id)))
    );
  }

  function advance(eventAt: number) {
    if (eventAt === at) return;
    at = eventAt;
    toolKeys.clear();
    checkpoints.clear();
  }

  for (const event of source.fileEvents) {
    if (event.at < at) continue;
    if (event.source === "tool") {
      if (event.at === at && toolKeys.has(event.key)) continue;
      const pending = event.changes.filter(affectsPreferences);
      if (pending.length === 0) continue;
      advance(event.at);
      toolKeys.add(event.key);
      for (const change of pending) changes.push(change);
      continue;
    }

    // A checkpoint can gain files as history loads. Remember its applied changes at the cursor time.
    const seen = (event.at === at ? checkpoints.get(event.key) : undefined) ?? new Set<string>();
    for (const change of event.changes) {
      if (!affectsPreferences(change)) continue;
      const { file } = change;
      const from = change.kind === "write" ? change.from : undefined;
      const mark = checkpointChangeMark(change.kind, file.id, from, from && file.path);
      if (
        seen.has(mark) ||
        (from?.id === file.id &&
          seen.has(checkpointChangeMark("delete", file.id)) &&
          seen.has(checkpointChangeMark("write", file.id)))
      ) {
        continue;
      }
      advance(event.at);
      seen.add(mark);
      checkpoints.set(event.key, seen);
      changes.push(change);
    }
  }
  if (changes.length === 0) return current;

  const replacements = new Map<string, DocumentPath | null>();
  const confirmed = new Set<string>();
  // Resolve each old identity to its final path before walking the saved lists.
  for (let index = changes.length - 1; index >= 0; index--) {
    const change = changes[index]!;
    confirmed.add(change.file.id);
    if (change.kind === "delete") {
      replacements.set(change.file.id, null);
    } else if (change.from !== undefined) {
      confirmed.add(change.from.id);
      if (!replacements.has(change.file.id)) replacements.set(change.file.id, change.file);
      replacements.set(change.from.id, replacements.get(change.file.id)!);
    }
  }
  const remapped = remapThreadDocumentPreferences(current, replacements, cwd);
  const missing = remapped.missing?.filter((path) => {
    const id = addedDocumentId(path, cwd);
    return id === null || !confirmed.has(id);
  });
  return {
    ...withThreadDocumentMissing(remapped, missing),
    fileChangeCursor: {
      at,
      keys: [
        ...toolKeys,
        ...Array.from(checkpoints, ([key, marks]) => `${key}#${[...marks].join(".")}`),
      ],
    },
  };
}

export function applyThreadDocumentFileStatus(
  current: ThreadDocumentPreferences,
  status: { readonly missing: readonly string[]; readonly present: readonly string[] },
  cwd: string | null,
): ThreadDocumentPreferences {
  const windows = isWindowsWorkspace(cwd);
  const tracked = trackedThreadDocumentIds(current, cwd);
  function pathsById(paths: readonly string[]) {
    const result = new Map<string, string>();
    for (const candidate of paths) {
      const path = storedDocumentPath(candidate, cwd);
      if (path === null) continue;
      const id = threadDocumentFileId(path, windows);
      if (isAbsolutePath(candidate) && (!isAbsolutePath(path) || !tracked.has(id))) continue;
      result.set(id, path);
    }
    return result;
  }

  const present = pathsById(status.present);
  const missing = pathsById(current.missing ?? []);
  const replacements = new Map<string, null>();
  for (const id of present.keys()) missing.delete(id);
  for (const [id, path] of pathsById(status.missing)) {
    if (present.has(id)) continue;
    replacements.set(id, null);
    if (!missing.has(id)) missing.set(id, path);
  }
  return withThreadDocumentMissing(remapThreadDocumentPreferences(current, replacements, cwd), [
    ...missing.values(),
  ]);
}

function remapThreadDocumentPreferences(
  preferences: ThreadDocumentPreferences,
  replacements: ReadonlyMap<string, DocumentPath | null>,
  cwd: string | null,
): ThreadDocumentPreferences {
  if (replacements.size === 0) return preferences;
  const destinations = new Set<string>();
  for (const replacement of replacements.values()) {
    if (replacement !== null) destinations.add(replacement.id);
  }
  function remap(tokens: readonly string[], kind: "id" | "path"): readonly string[] {
    const seen = new Set<string>();
    const next: string[] = [];
    for (const token of tokens) {
      const id = kind === "id" ? token : addedDocumentId(token, cwd);
      const replacement = id === null ? undefined : replacements.get(id);
      if (replacement === null) continue;
      const nextId = replacement?.id ?? id;
      if (nextId !== null && destinations.has(nextId)) {
        if (seen.has(nextId)) continue;
        seen.add(nextId);
      }
      next.push(
        replacement === undefined ? token : kind === "id" ? replacement.id : replacement.path,
      );
    }
    return sameDocumentList(next, tokens) ? tokens : next;
  }

  const { order: currentOrder, ...rest } = preferences;
  const pinned = remap(preferences.pinned, "id");
  const removed = remap(preferences.removed, "id");
  const added = remap(preferences.added, "path");
  const order = currentOrder === undefined ? undefined : remap(currentOrder, "id");
  if (
    pinned === preferences.pinned &&
    removed === preferences.removed &&
    added === preferences.added &&
    order === currentOrder
  ) {
    return preferences;
  }
  return { ...rest, pinned, removed, added, ...(order?.length ? { order } : {}) };
}

function withThreadDocumentMissing(
  preferences: ThreadDocumentPreferences,
  missing: readonly string[] | undefined,
): ThreadDocumentPreferences {
  const { missing: current, ...rest } = preferences;
  if (sameDocumentList(current ?? [], missing ?? [])) return preferences;
  return missing?.length ? { ...rest, missing } : rest;
}

function sameDocumentList(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}
