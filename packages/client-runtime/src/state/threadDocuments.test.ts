import {
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  MessageId,
  PlanId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { ChatFileAttachment } from "@t3tools/contracts/chatAttachment";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import type { ThreadStructureTurnItem, ThreadStructureVisibleTurnItem } from "./models.ts";
import type { ThreadCheckpointSummary } from "./threadCheckpoints.ts";
import {
  addThreadDocumentAttachment,
  addThreadDocumentFile,
  applyThreadDocumentFileStatus,
  decodeThreadDocumentPreferencesByKey,
  deriveThreadDocumentSource,
  deriveThreadDocuments,
  EMPTY_THREAD_DOCUMENT_PREFERENCES,
  groupThreadDocuments,
  isThreadDocumentPreferencesEmpty,
  moveThreadDocument,
  reconcileThreadDocumentPreferences,
  setThreadDocumentState,
  threadDocumentCheckPaths,
  threadDocumentDirectories,
  threadDocumentFilePath,
  threadDocumentMoveBounds,
  threadDocumentPlanId,
  ThreadDocumentPreferences,
  type ThreadDocument,
} from "./threadDocuments.ts";

const threadId = ThreadId.make("thread");
const firstRun = RunId.make("first");
const secondRun = RunId.make("second");
const thirdRun = RunId.make("third");
const time = (minute: number) => `2026-12-27T00:${String(minute).padStart(2, "0")}:00.000Z`;
const decodePreferences = Schema.decodeSync(ThreadDocumentPreferences);
const encodePreferences = Schema.encodeSync(ThreadDocumentPreferences);

function base(id: string, minute: number, runId = firstRun) {
  const updatedAt = DateTime.makeUnsafe(time(minute));
  return {
    id: TurnItemId.make(id),
    threadId,
    runId,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: minute,
    status: "completed" as const,
    title: null,
    startedAt: updatedAt,
    completedAt: updatedAt,
    updatedAt,
  };
}

function row(
  item: ThreadStructureTurnItem,
  visibility: ThreadStructureVisibleTurnItem["visibility"] = "local",
): ThreadStructureVisibleTurnItem {
  return {
    position: item.ordinal,
    item,
    sourceItemId: item.id,
    sourceThreadId: item.threadId,
    visibility,
  };
}

const file = (path: string, kind = "modified") => ({ path, kind, additions: 0, deletions: 2 });

function checkpoint(
  runId: RunId,
  minute: number,
  files: ThreadCheckpointSummary["files"],
  overrides: Partial<ThreadCheckpointSummary> = {},
): ThreadCheckpointSummary {
  return {
    runId,
    checkpointRef: CheckpointRef.make(runId),
    checkpointTurnCount: minute,
    assistantMessageId: null,
    status: "ready",
    completedAt: time(minute),
    files,
    ...overrides,
  };
}

describe("deriveThreadDocuments", () => {
  it("keeps the latest nonempty plan revision and its markdown alongside a same-named file", () => {
    const planId = PlanId.make("notes.md");
    const inheritedPlanId = PlanId.make("inherited.md");
    const plan = (id: string, minute: number, markdown: string) =>
      row({ ...base(id, minute), type: "proposed_plan", planId, markdown, streaming: false });

    expect(
      deriveThreadDocuments(
        [
          plan("new", 4, "# Setup &amp; review\n\nProposed changes."),
          plan("old", 1, "# Earlier revision"),
          plan("empty", 5, " \n\t"),
          row({ ...base("todo", 6), type: "todo_list", planId, steps: [] }),
          row({ ...base("written", 3), type: "file_change", fileName: "./notes.md" }),
          row(
            {
              ...base("inherited-plan", 7),
              type: "proposed_plan",
              planId: inheritedPlanId,
              markdown: "# Inherited plan",
              streaming: false,
            },
            "inherited",
          ),
        ],
        [],
        null,
      ),
    ).toEqual([
      {
        kind: "plan",
        id: "plan:notes.md",
        markdown: "# Setup &amp; review\n\nProposed changes.",
        title: "Setup & review",
        updatedAt: time(4),
      },
      {
        kind: "file",
        id: "markdown:notes.md",
        path: "notes.md",
        title: "notes.md",
        updatedAt: time(3),
      },
    ]);
  });

  it("reconciles Windows tool changes and nested checkpoints without resurrecting old paths", () => {
    const root = "C:\\Work\\Project";
    const repo = (name: string, cwd: string) => ({
      scopeId: CheckpointScopeId.make(name),
      repositoryPath: cwd,
      relativePath: name,
      name,
      cwd,
      baselineMissing: false,
      files: [file("README.md"), file("../wrong-repo.md")],
    });
    const documents = deriveThreadDocuments(
      [
        row({
          ...base("earlier-edits", 1),
          type: "file_change",
          fileName: "aggregate",
          changes: [
            { operation: "modify", path: "DOCS\\Reference.md" },
            { operation: "modify", path: "docs/old.md" },
            { operation: "modify", path: "docs/gone.md" },
          ],
        }),
        row({
          ...base("file-patch", 4, secondRun),
          type: "file_change",
          fileName: "aggregate",
          changes: [
            { operation: "update", path: "c:/work/project/docs/reference.MD" },
            { operation: "update", path: "docs/Renamed.md", oldPath: "DOCS\\old.md" },
            { operation: "read", path: "docs/read.md" },
            { operation: "add", path: "C:/Work/Project-neighbor/outside.md" },
            { operation: "add", path: "C:/Work/Project/dir/../../escaped.md" },
            { operation: "add", path: "dir/.. /unsafe.md" },
            { operation: "add", path: "C:drive-relative.md" },
            { operation: "add", path: "src/index.ts" },
          ],
        }),
        row({
          ...base("delete", 5, secondRun),
          type: "file_change",
          fileName: "docs/GONE.md",
          operation: "delete",
        }),
        row({
          ...base("failed", 6, secondRun),
          type: "file_change",
          fileName: "failed.md",
          status: "failed",
        }),
        row({
          ...base("declined", 6, secondRun),
          type: "file_change",
          fileName: "declined.md",
          toolNonExecutionKind: "declined",
        }),
        row(
          { ...base("inherited", 6, secondRun), type: "file_change", fileName: "inherited.md" },
          "inherited",
        ),
      ],
      [
        checkpoint(secondRun, 7, [
          file("docs/OLD.md"),
          file("docs/gone.md"),
          file("docs/reference.md"),
          file("./docs/extra.md"),
          file("docs/manual.mdx"),
        ]),
        checkpoint(thirdRun, 8, [], {
          status: "missing",
          repositories: [repo("nested", `${root}\\nested`), repo("sibling", "C:\\Work\\Sibling")],
        }),
      ],
      root,
    );

    expect(documents.map((document) => [document.id, document.title, document.updatedAt])).toEqual([
      ["markdown:nested/readme.md", "README.md", time(8)],
      ["markdown:docs/extra.md", "extra.md", time(7)],
      ["markdown:docs/reference.md", "reference.MD", time(4)],
      ["markdown:docs/renamed.md", "Renamed.md", time(4)],
    ]);
  });

  it("allows recreation in a later turn and treats only explicit deletions as absent", () => {
    const first = checkpoint(firstRun, 1, [
      file("notes.md"),
      file("obsolete.md"),
      file("stable.md"),
    ]);
    const second = checkpoint(secondRun, 3, [file("notes.md"), file("obsolete.md", "deleted")]);
    const third = checkpoint(thirdRun, 4, [file("notes.md")]);
    const deleted = row({
      ...base("removed", 2, secondRun),
      type: "file_change",
      fileName: "/work/tree/notes.md",
      operation: "delete",
    });
    const error = checkpoint(thirdRun, 5, [file("error.md")], { status: "error" });
    const stale = checkpoint(thirdRun, 6, [file("stale.md")], { status: "stale" });

    expect(
      deriveThreadDocuments([deleted], [third, error, second, stale, first], "/work/tree"),
    ).toEqual([
      {
        kind: "file",
        id: "markdown:notes.md",
        path: "notes.md",
        title: "notes.md",
        updatedAt: time(4),
      },
      {
        kind: "file",
        id: "markdown:stable.md",
        path: "stable.md",
        title: "stable.md",
        updatedAt: time(1),
      },
    ]);
  });

  it("clears deleted preferences and keeps a same-checkpoint recreation as a new document", () => {
    const cwd = "C:\\Work";
    const docId = "markdown:docs/guide.md";
    const scriptId = "file:src/run.ts";
    const untouched = "markdown:archive/guide.md";
    const original = {
      pinned: [docId, untouched],
      removed: [docId],
      added: ["Docs/guide.md", "src/Run.ts"],
      order: [docId, scriptId],
    };
    const source = deriveThreadDocumentSource(
      [
        row({
          ...base("edited-before-checkpoint", 2, secondRun),
          type: "file_change",
          fileName: "aggregate",
          changes: [
            { operation: "update", path: "docs/guide.md" },
            { operation: "update", path: "src/run.ts" },
          ],
        }),
      ],
      [
        checkpoint(secondRun, 3, [
          file("docs/Guide.MD", "added"),
          file("docs/Guide.MD", "deleted"),
          file("SRC/run.ts", "deleted"),
        ]),
        checkpoint(firstRun, 2, [file("docs/guide.md")]),
      ],
      cwd,
    );
    const reconciled = reconcileThreadDocumentPreferences(original, source, cwd);
    expect(reconciled).toMatchObject({ pinned: [untouched], removed: [], added: [] });
    expect(reconciled.order).toBeUndefined();
    expect(groupThreadDocuments(source.documents, reconciled, cwd).primary).toMatchObject([
      { id: docId, path: "docs/Guide.MD", updatedAt: time(3) },
    ]);

    const readded = addThreadDocumentFile(reconciled, "src/Run.ts", cwd);
    const repinned = setThreadDocumentState(readded, docId, "pinned", cwd);
    expect(decodePreferences(encodePreferences(repinned))).toEqual(repinned);
    expect(reconcileThreadDocumentPreferences(repinned, source, cwd)).toBe(repinned);
    expect(
      groupThreadDocuments(source.documents, repinned, cwd).primary.map(({ id }) => id),
    ).toEqual([docId, scriptId]);
  });

  it.each(["checkpoint", "tool"] as const)(
    "preserves preferences for a Windows case-only rename from a %s in either order",
    (event) => {
      const cwd = "C:\\Work";
      const id = "markdown:docs/a.md";
      const original = {
        pinned: [id],
        removed: [id],
        added: ["docs/a.md"],
        order: [id],
      };
      const deleted = { operation: "delete", path: "docs/a.md" };
      const added = { operation: "add", path: "Docs/A.MD" };
      for (const changes of [
        [deleted, added],
        [added, deleted],
      ]) {
        const source =
          event === "checkpoint"
            ? deriveThreadDocumentSource(
                [],
                [
                  checkpoint(
                    firstRun,
                    1,
                    changes.map(({ path, operation }) => file(path, operation)),
                  ),
                ],
                cwd,
              )
            : deriveThreadDocumentSource(
                [row({ ...base("rename", 1), type: "file_change", fileName: added.path, changes })],
                [],
                cwd,
              );
        const reconciled = reconcileThreadDocumentPreferences(original, source, cwd);
        expect(reconciled).toMatchObject({ ...original, added: [added.path] });
        expect(source.documents).toMatchObject([{ id, path: added.path }]);
        expect(reconcileThreadDocumentPreferences(reconciled, source, cwd)).toBe(reconciled);
      }
    },
  );

  it("keeps a Windows deletion and differently cased addition in distinct checkpoints separate", () => {
    const cwd = "C:\\Work";
    const oldPath = "docs/a.md";
    const newPath = "Docs/A.MD";
    const id = `markdown:${oldPath}`;
    const source = deriveThreadDocumentSource(
      [],
      [
        checkpoint(firstRun, 1, [file(oldPath, "delete")]),
        checkpoint(secondRun, 1, [file(newPath, "add")], { checkpointTurnCount: 2 }),
      ],
      cwd,
    );
    const original = { pinned: [id], removed: [id], added: [oldPath], order: [id] };
    const reconciled = reconcileThreadDocumentPreferences(original, source, cwd);
    expect(reconciled).toMatchObject({ pinned: [], removed: [], added: [] });
    expect(reconciled.order).toBeUndefined();
    expect(reconciled.fileChangeCursor?.keys).toHaveLength(2);
    expect(source.documents).toMatchObject([{ id, path: newPath }]);
  });

  it("groups a large checkpoint and leaves preferences alone for ordinary writes", () => {
    const cwd = "/work";
    const current = EMPTY_THREAD_DOCUMENT_PREFERENCES;
    const files = Array.from({ length: 2000 }, (_, index) =>
      file(`src/unrelated-${index}.ts`, index % 2 === 0 ? "modified" : "added"),
    );
    const source = deriveThreadDocumentSource([], [checkpoint(firstRun, 1, files)], cwd);
    expect(source.documents).toEqual([]);
    expect(source.fileEvents).toHaveLength(1);
    expect(source.fileEvents[0]?.changes).toHaveLength(files.length);
    expect(reconcileThreadDocumentPreferences(current, source, cwd)).toBe(current);

    const mixed = deriveThreadDocumentSource(
      [],
      [checkpoint(firstRun, 1, [...files, file("src/selected.ts", "deleted")])],
      cwd,
    );
    const selected = addThreadDocumentFile(current, "src/selected.ts", cwd);
    const reconciled = reconcileThreadDocumentPreferences(selected, mixed, cwd);
    expect(reconciled.added).toEqual([]);
    expect(reconciled.fileChangeCursor?.keys).toHaveLength(1);
    expect(JSON.stringify(reconciled.fileChangeCursor).length).toBeLessThan(128);

    const modified = checkpoint(secondRun, 2, [file("notes.md")]);
    const modification = deriveThreadDocumentSource([], [modified], cwd);
    expect(reconcileThreadDocumentPreferences(current, modification, cwd)).toBe(current);
    const missing = applyThreadDocumentFileStatus(
      current,
      { missing: ["notes.md"], present: [] },
      cwd,
    );
    expect(reconcileThreadDocumentPreferences(missing, modification, cwd)).toBe(missing);
  });

  it("applies newly visible changes at the same timestamp without replaying checkpoint deletions", () => {
    const cwd = "/work";
    const oldPath = "src/removed.ts";
    const newPath = "src/newly-removed.ts";
    const secondPath = "src/second-removed.ts";
    const oldDeletion = file(oldPath, "deleted");
    const first = checkpoint(firstRun, 1, [oldDeletion], {
      checkpointId: CheckpointId.make("one"),
    });
    const second = checkpoint(firstRun, 1, [file(secondPath, "deleted")], {
      checkpointId: CheckpointId.make("two"),
    });
    const initialSource = deriveThreadDocumentSource([], [first], cwd);
    const expandedSource = deriveThreadDocumentSource(
      [],
      [
        { ...first, files: [oldDeletion, file(newPath, "deleted"), file("src/ordinary.ts")] },
        second,
      ],
      cwd,
    );

    const observed = reconcileThreadDocumentPreferences(
      EMPTY_THREAD_DOCUMENT_PREFERENCES,
      initialSource,
      cwd,
    );
    const legacy = decodePreferences({
      ...EMPTY_THREAD_DOCUMENT_PREFERENCES,
      fileChangeCursor: {
        at: Date.parse(time(1)),
        keys: [
          JSON.stringify(["checkpoint", firstRun, first.checkpointId, `file:${oldPath}`, "delete"]),
        ],
      },
    });
    for (const current of [observed, legacy]) {
      const withFiles = [oldPath, newPath, secondPath].reduce(
        (preferences, path) => addThreadDocumentFile(preferences, path, cwd),
        current,
      );
      expect(reconcileThreadDocumentPreferences(withFiles, initialSource, cwd)).toBe(withFiles);
      const reconciled = reconcileThreadDocumentPreferences(withFiles, expandedSource, cwd);
      expect(reconciled.added).toEqual([oldPath]);
      expect(reconciled.fileChangeCursor?.keys).toHaveLength(2);
      const encodedCursor = JSON.stringify(reconciled.fileChangeCursor);
      for (const path of [oldPath, newPath, secondPath, "src/ordinary.ts"]) {
        expect(encodedCursor).not.toContain(path);
      }
      const readded = addThreadDocumentFile(reconciled, newPath, cwd);
      const restored = decodePreferences(encodePreferences(readded));
      expect(reconcileThreadDocumentPreferences(restored, expandedSource, cwd)).toBe(restored);
    }
  });

  it("moves preferences along explicit rename chains and preserves Windows case-only renames", () => {
    const cwd = "C:\\Work";
    const original = {
      pinned: ["file:src/run.ts", "file:scripts/run.ts", "file:unloaded/run.ts"],
      removed: ["markdown:old/guide.md", "markdown:other/guide.md"],
      added: ["SRC/run.ts", "Scripts/Run.ts", "unloaded/Run.ts"],
      order: ["file:src/run.ts", "file:scripts/run.ts"],
    };
    const source = deriveThreadDocumentSource(
      [
        row({
          ...base("case-only", 5, secondRun),
          type: "file_change",
          fileName: "aggregate",
          changes: [{ operation: "move", oldPath: "scripts/run.ts", path: "Scripts/RUN.ts" }],
        }),
        row({
          ...base("moves", 3, firstRun),
          type: "file_change",
          fileName: "aggregate",
          changes: [
            { operation: "update", oldPath: "src/run.ts", path: "temp/run.ts" },
            { operation: "move", oldPath: "temp/run.ts", path: "scripts/run.ts" },
            { operation: "update", oldPath: "OLD/guide.md", path: "Docs/Guide.md" },
            { operation: "move", path: "unknown/Guide.md" },
          ],
        }),
      ],
      [],
      cwd,
    );

    const reconciled = reconcileThreadDocumentPreferences(original, source, cwd);
    expect(reconciled).toMatchObject({
      pinned: ["file:scripts/run.ts", "file:unloaded/run.ts"],
      removed: ["markdown:docs/guide.md", "markdown:other/guide.md"],
      added: ["Scripts/RUN.ts", "unloaded/Run.ts"],
      order: ["file:scripts/run.ts"],
    });
    expect(source.documents.map(({ id }) => id)).toEqual([
      "markdown:docs/guide.md",
      "markdown:unknown/guide.md",
    ]);
    expect(reconcileThreadDocumentPreferences(reconciled, source, cwd)).toBe(reconciled);
  });

  it("follows explicitly added files across the workspace boundary without collecting external Markdown", () => {
    const cwd = "C:\\Work\\Project";
    const original = {
      added: ["Notes.md"],
      pinned: ["markdown:notes.md"],
      removed: [],
      order: ["markdown:notes.md"],
    };
    const movedOut = row({
      ...base("moved-out", 1),
      type: "file_change",
      fileName: "D:\\Shared\\Notes.md",
      changes: [
        { operation: "rename", path: "D:\\Shared\\Notes.md", oldPath: "Notes.md" },
        { operation: "add", path: "../unselected.md" },
      ],
    });
    const source = deriveThreadDocumentSource([movedOut], [], cwd);
    expect(source.documents).toEqual([]);
    expect(
      threadDocumentCheckPaths(
        groupThreadDocuments(source.documents, EMPTY_THREAD_DOCUMENT_PREFERENCES, cwd),
        EMPTY_THREAD_DOCUMENT_PREFERENCES,
        cwd,
      ),
    ).toEqual([]);

    const external = reconcileThreadDocumentPreferences(original, source, cwd);
    expect(external).toMatchObject({
      added: ["D:/Shared/Notes.md"],
      pinned: ["markdown:d:/shared/notes.md"],
      order: ["markdown:d:/shared/notes.md"],
    });
    const movedBack = deriveThreadDocumentSource(
      [
        movedOut,
        row({
          ...base("moved-back", 2, secondRun),
          type: "file_change",
          fileName: "docs/Moved.md",
          changes: [{ operation: "rename", path: "docs/Moved.md", oldPath: "/d:/shared/NOTES.md" }],
        }),
      ],
      [],
      cwd,
    );
    const restored = reconcileThreadDocumentPreferences(external, movedBack, cwd);
    expect(restored).toMatchObject({
      added: ["docs/Moved.md"],
      pinned: ["markdown:docs/moved.md"],
      order: ["markdown:docs/moved.md"],
    });
    expect(groupThreadDocuments(movedBack.documents, restored, cwd).primary).toMatchObject([
      { path: "docs/Moved.md", updatedAt: time(2) },
    ]);
  });

  it("clears a deleted external file preference and leaves a recreation available for manual addition", () => {
    const cwd = "/work/project";
    const path = "/work/shared/notes.md";
    const id = `markdown:${path}`;
    const added = addThreadDocumentFile(EMPTY_THREAD_DOCUMENT_PREFERENCES, path, cwd);
    const pinned = setThreadDocumentState(added, id, "pinned", cwd);
    const source = deriveThreadDocumentSource(
      [],
      [
        checkpoint(firstRun, 1, [file(path, "deleted")]),
        checkpoint(secondRun, 2, [file(path, "added")]),
      ],
      cwd,
    );
    const deleted = reconcileThreadDocumentPreferences(pinned, source, cwd);
    expect(deleted).toMatchObject({ pinned: [], added: [], removed: [] });
    expect(groupThreadDocuments(source.documents, deleted, cwd).primary).toEqual([]);

    const readded = addThreadDocumentFile(deleted, path, cwd);
    expect(reconcileThreadDocumentPreferences(readded, source, cwd)).toBe(readded);
    expect(groupThreadDocuments(source.documents, readded, cwd).primary).toMatchObject([
      { id, path },
    ]);
  });
});

function markdownDocument(minute: number): ThreadDocument {
  const path = `notes-${minute}.md`;
  return { kind: "file", id: `markdown:${path}`, path, title: path, updatedAt: time(minute) };
}

function fileAttachment(id: string, name: string): ChatFileAttachment {
  return { type: "file", id, name, mimeType: "text/plain", sizeBytes: 10 };
}

describe("thread document preferences", () => {
  it("removes a pinned plan and restores its original preview in time order", () => {
    const newer = markdownDocument(2);
    const older = {
      kind: "plan" as const,
      id: threadDocumentPlanId(PlanId.make("rollout")),
      title: "Rollout",
      markdown: "# Rollout\n\nVerify the change.",
      updatedAt: time(1),
    };
    const documents = [newer, older];
    const original = { pinned: ["missing-pinned", newer.id], removed: ["plan:missing"], added: [] };
    const pinned = setThreadDocumentState(original, older.id, "pinned");
    expect(pinned.pinned).toEqual([older.id, "missing-pinned", newer.id]);
    expect(groupThreadDocuments(documents, pinned).primary).toEqual([older, newer]);

    const removed = setThreadDocumentState(pinned, older.id, "removed");
    expect(removed.removed).toEqual(["plan:missing", "plan:rollout"]);
    expect(removed.pinned).toEqual(original.pinned);
    expect(groupThreadDocuments(documents, removed)).toEqual({
      primary: [newer],
      more: [],
    });
    const restored = setThreadDocumentState(removed, older.id, "normal");
    expect(restored).toEqual(original);
    expect(groupThreadDocuments(documents, restored).primary).toEqual(documents);
    expect(pinned.pinned).toEqual([older.id, "missing-pinned", newer.id]);

    const repinned = setThreadDocumentState(removed, older.id, "pinned");
    expect(repinned).toEqual(pinned);
  });

  it("caps the primary group at five and keeps overflow pins first", () => {
    const documents = [8, 7, 6, 5, 4, 3, 2, 1].map(markdownDocument);
    const pinned = documents.slice(2).reverse();
    const pinnedIds = pinned.map(({ id }) => id);
    expect(groupThreadDocuments(documents, EMPTY_THREAD_DOCUMENT_PREFERENCES)).toEqual({
      primary: documents.slice(0, 5),
      more: documents.slice(5),
    });
    expect(
      groupThreadDocuments(documents, {
        ...EMPTY_THREAD_DOCUMENT_PREFERENCES,
        pinned: ["missing", ...pinnedIds, ...pinnedIds],
      }),
    ).toEqual({
      primary: pinned.slice(0, 5),
      more: [...pinned.slice(5), ...documents.slice(0, 2)],
    });
  });

  it("moves across the five-document cutoff and to either end of a 35-document group", () => {
    const documents = Array.from({ length: 35 }, (_, index) => markdownDocument(index + 1));
    const [first, , , , fifth, sixth] = documents;
    const last = documents.at(-1);
    if (!first || !fifth || !sixth || !last) throw new Error("Missing document fixtures");

    const preferences = EMPTY_THREAD_DOCUMENT_PREFERENCES;
    const groups = groupThreadDocuments(documents, preferences);
    const bounds = threadDocumentMoveBounds(groups, preferences);
    expect(bounds.size).toBe(35);
    expect(bounds.get(first.id)).toEqual({ canMoveUp: false, canMoveDown: true });
    expect(bounds.get(fifth.id)).toEqual({ canMoveUp: true, canMoveDown: true });
    expect(bounds.get(sixth.id)).toEqual({ canMoveUp: true, canMoveDown: true });
    expect(bounds.get(last.id)).toEqual({ canMoveUp: true, canMoveDown: false });
    expect(moveThreadDocument(preferences, groups, first.id, "first")).toBe(preferences);
    expect(moveThreadDocument(preferences, groups, last.id, "down")).toBe(preferences);

    const raised = moveThreadDocument(preferences, groups, sixth.id, "up");
    const raisedGroups = groupThreadDocuments(documents, raised);
    expect(raisedGroups.primary).toEqual([...documents.slice(0, 4), sixth]);
    expect(raisedGroups.more[0]).toBe(fifth);

    const lowered = moveThreadDocument(raised, raisedGroups, sixth.id, "down");
    const loweredGroups = groupThreadDocuments(documents, lowered);
    expect(loweredGroups).toEqual(groups);

    const movedFirst = moveThreadDocument(lowered, loweredGroups, last.id, "first");
    const firstGroups = groupThreadDocuments(documents, movedFirst);
    expect(firstGroups.primary).toEqual([last, ...documents.slice(0, 4)]);
    expect(movedFirst.order).toEqual([last.id, ...documents.slice(0, -1).map(({ id }) => id)]);
    const movedLast = moveThreadDocument(movedFirst, firstGroups, last.id, "last");
    expect(groupThreadDocuments(documents, movedLast)).toEqual(groups);
  });

  it("keeps pin boundaries across overflow and retains a pin from an unloaded page", () => {
    const documents = [9, 8, 7, 6, 5, 4, 3, 2, 1].map(markdownDocument);
    const pins = [9, 8, 7, 6, 5, 4].map((minute) => markdownDocument(minute).id);
    const firstPinned = markdownDocument(9).id;
    const lastPinned = markdownDocument(4).id;
    const removedId = markdownDocument(3).id;
    const firstNormal = markdownDocument(2).id;
    const missingId = "plan:previous-page";
    const preferences = {
      ...EMPTY_THREAD_DOCUMENT_PREFERENCES,
      pinned: [missingId, ...pins],
      removed: [removedId],
    };
    const groups = groupThreadDocuments(documents, { ...preferences, removed: [] });
    const bounds = threadDocumentMoveBounds(groups, preferences);
    expect(bounds.has(missingId)).toBe(false);
    expect(bounds.has(removedId)).toBe(false);
    expect(bounds.get(lastPinned)).toEqual({ canMoveUp: true, canMoveDown: false });
    expect(bounds.get(firstNormal)).toEqual({ canMoveUp: false, canMoveDown: true });
    expect(moveThreadDocument(preferences, groups, lastPinned, "down")).toBe(preferences);
    expect(moveThreadDocument(preferences, groups, firstNormal, "up")).toBe(preferences);
    expect(moveThreadDocument(preferences, groups, removedId, "first")).toBe(preferences);
    expect(moveThreadDocument(preferences, groups, missingId, "last")).toBe(preferences);

    const moved = moveThreadDocument(preferences, groups, lastPinned, "first");
    expect(moved.pinned).toEqual([missingId, lastPinned, ...pins.slice(0, -1)]);
    const movedGroups = groupThreadDocuments(documents, moved);
    expect(movedGroups.primary[0]?.id).toBe(lastPinned);
    expect(movedGroups.primary[1]?.id).toBe(firstPinned);
    expect(movedGroups.more.map(({ id }) => id)).toEqual([
      markdownDocument(5).id,
      firstNormal,
      markdownDocument(1).id,
    ]);
  });

  it("retains the saved normal order through paging, timestamp changes and new automatic files", () => {
    const older = markdownDocument(1);
    const newer = markdownDocument(2);
    const earlierPage = markdownDocument(3);
    const incoming = markdownDocument(5);
    const updatedNewer = { ...newer, updatedAt: time(4) };
    const preferences = {
      ...EMPTY_THREAD_DOCUMENT_PREFERENCES,
      order: [newer.id, earlierPage.id, older.id],
    };
    const page = groupThreadDocuments([newer, older], preferences);
    const moved = moveThreadDocument(preferences, page, newer.id, "last");
    expect(moved.order).toEqual([earlierPage.id, older.id, newer.id]);
    expect(
      groupThreadDocuments([incoming, updatedNewer, earlierPage, older], moved).primary,
    ).toEqual([earlierPage, older, updatedNewer, incoming]);

    const pinned = setThreadDocumentState(moved, older.id, "pinned");
    expect(pinned.order).toEqual([earlierPage.id, newer.id]);
    expect(setThreadDocumentState(pinned, older.id, "normal").order).toEqual([
      older.id,
      earlierPage.id,
      newer.id,
    ]);
    const legacyPin = { ...EMPTY_THREAD_DOCUMENT_PREFERENCES, pinned: [older.id] };
    const unpinned = setThreadDocumentState(legacyPin, older.id, "normal");
    expect(groupThreadDocuments([newer, older], unpinned).primary).toEqual([older, newer]);
  });

  it("puts newly selected files and attachments first while preserving repeated selections", () => {
    const cwd = "C:\\Work\\Project";
    const markdown = markdownDocument(1);
    const fileId = "file:src/run.ts";
    const attachment = fileAttachment("report", "report.txt");
    const attachmentId = "attachment:report";
    const message = row({
      ...base("uploaded-report", 2),
      type: "user_message",
      messageId: MessageId.make("uploaded-report"),
      createdBy: "user",
      creationSource: "web",
      inputIntent: "turn_start",
      text: "",
      attachments: [attachment],
    });
    const preferences = { ...EMPTY_THREAD_DOCUMENT_PREFERENCES, order: [markdown.id] };
    const withFile = addThreadDocumentFile(preferences, "SRC\\run.ts", cwd);
    expect(withFile.order).toEqual([fileId, markdown.id]);
    const withAttachment = addThreadDocumentAttachment(withFile, attachment.id);
    expect(withAttachment.order).toEqual([attachmentId, fileId, markdown.id]);
    const groups = groupThreadDocuments([markdown], withAttachment, cwd, [message]);
    const moved = moveThreadDocument(withAttachment, groups, markdown.id, "first");
    const repeatedFile = addThreadDocumentFile(moved, "src/Run.ts", cwd);
    expect(repeatedFile.added).toEqual([attachmentId, "src/Run.ts"]);
    expect(repeatedFile.order).toEqual([markdown.id, attachmentId, fileId]);
    expect(addThreadDocumentAttachment(repeatedFile, attachment.id)).toBe(repeatedFile);

    const withoutFile = setThreadDocumentState(repeatedFile, fileId, "removed", cwd);
    const withoutAttachment = setThreadDocumentState(withoutFile, attachmentId, "removed", cwd);
    const removed = setThreadDocumentState(withoutAttachment, markdown.id, "removed", cwd);
    expect(removed).toEqual({ pinned: [], removed: [markdown.id], added: [] });
    expect(groupThreadDocuments([markdown], removed, cwd, [message]).primary).toEqual([]);
  });

  it("excludes removed documents even if a saved preference also pins or adds them", () => {
    const newer = markdownDocument(2);
    const older = markdownDocument(1);
    expect(
      groupThreadDocuments([newer, older], {
        pinned: [older.id, newer.id],
        removed: [older.id, "plan:missing", newer.id, older.id],
        added: ["notes-1.md", "notes-2.md"],
      }),
    ).toEqual({ primary: [], more: [] });
  });

  it("promotes manually added files and deduplicates Windows paths without losing real timestamps", () => {
    const cwd = "C:\\Work\\Project";
    const newest = markdownDocument(3);
    const pinned = markdownDocument(2);
    const manuallyAdded = markdownDocument(1);
    const documents = [newest, pinned, manuallyAdded];
    const preferences = setThreadDocumentState(
      EMPTY_THREAD_DOCUMENT_PREFERENCES,
      pinned.id,
      "pinned",
    );
    const withDuplicate = addThreadDocumentFile(preferences, "/c:/work/PROJECT/NOTES-1.MD", cwd);
    const withScript = addThreadDocumentFile(withDuplicate, "SRC\\index.ts", cwd);
    const withRepeatedScript = addThreadDocumentFile(withScript, "./src/../src/Index.ts", cwd);

    expect(withRepeatedScript.added).toEqual(["src/Index.ts", "NOTES-1.MD"]);
    expect(groupThreadDocuments(documents, withRepeatedScript, cwd)).toEqual({
      primary: [
        pinned,
        {
          kind: "file",
          id: "file:src/index.ts",
          path: "src/Index.ts",
          title: "Index.ts",
          updatedAt: null,
        },
        manuallyAdded,
        newest,
      ],
      more: [],
    });
  });

  it("orders external workbooks independently of same-named workspace files", () => {
    const cwd = "C:\\Work\\Project";
    const workbook = "Budget.xlsx";
    const external = "D:/Shared/BUDGET.xlsx";
    const externalId = "file:d:/shared/budget.xlsx";
    const insideId = "file:budget.xlsx";
    const original = { ...EMPTY_THREAD_DOCUMENT_PREFERENCES, added: ["../legacy.xlsx"] };
    const inside = addThreadDocumentFile(original, workbook, cwd);
    const outside = addThreadDocumentFile(inside, "d:\\shared\\budget.xlsx", cwd);
    const added = addThreadDocumentFile(outside, `/${external}`, cwd);
    expect(added.added).toEqual([external, workbook, "../legacy.xlsx"]);
    const groups = groupThreadDocuments([], added, cwd);
    expect(groups.primary.map(({ id }) => id)).toEqual([externalId, insideId]);
    expect([...threadDocumentDirectories(groups, cwd)]).toEqual([
      [externalId, "D:/Shared/"],
      [insideId, "./"],
    ]);
    const moved = moveThreadDocument(added, groups, externalId, "down");
    const reordered = groupThreadDocuments([], moved, cwd);
    expect(reordered.primary.map(({ id }) => id)).toEqual([insideId, externalId]);
    expect(threadDocumentCheckPaths(reordered, moved, cwd)).toEqual([workbook, external]);
  });

  it("cleans up external Markdown case-insensitively without leaving an automatic exclusion", () => {
    const cwd = "C:\\Work";
    const path = "D:/Shared/Notes.md";
    const id = "markdown:d:/shared/notes.md";
    const added = addThreadDocumentFile(EMPTY_THREAD_DOCUMENT_PREFERENCES, path, cwd);
    const pinned = setThreadDocumentState(added, id, "pinned", cwd);
    expect(setThreadDocumentState(pinned, id, "removed", cwd)).toEqual(
      EMPTY_THREAD_DOCUMENT_PREFERENCES,
    );

    const missing = applyThreadDocumentFileStatus(
      pinned,
      { present: [], missing: ["d:/shared/NOTES.md", "D:/Unselected.md"] },
      cwd,
    );
    expect(missing).toEqual({
      ...EMPTY_THREAD_DOCUMENT_PREFERENCES,
      missing: ["d:/shared/NOTES.md"],
    });
    const groups = groupThreadDocuments([], missing, cwd);
    expect(threadDocumentCheckPaths(groups, missing, cwd)).toEqual(["d:/shared/NOTES.md"]);
    expect(applyThreadDocumentFileStatus(missing, { present: [path], missing: [] }, cwd)).toEqual(
      EMPTY_THREAD_DOCUMENT_PREFERENCES,
    );
    expect(setThreadDocumentState(missing, id, "removed", cwd)).toEqual(
      EMPTY_THREAD_DOCUMENT_PREFERENCES,
    );
  });

  it("keeps an exclusion for removed automatic Markdown and clears it when the file is re-added", () => {
    const cwd = "C:\\Work\\Project";
    const document = markdownDocument(1);
    const original = addThreadDocumentFile(EMPTY_THREAD_DOCUMENT_PREFERENCES, "NOTES-1.MD", cwd);
    const pinned = setThreadDocumentState(original, document.id, "pinned", cwd);
    expect(setThreadDocumentState(pinned, document.id, "normal", cwd)).toEqual(original);

    const removed = setThreadDocumentState(pinned, document.id, "removed", cwd);
    expect(removed).toEqual({ pinned: [], removed: [document.id], added: [] });
    expect(groupThreadDocuments([document], removed, cwd)).toEqual({ primary: [], more: [] });
    const readded = addThreadDocumentFile(removed, "c:/work/PROJECT/Notes-1.md", cwd);
    expect(readded).toEqual({ pinned: [], removed: [], added: ["Notes-1.md"] });
    expect(groupThreadDocuments([document], readded, cwd).primary).toEqual([document]);
  });

  it("checks removed Markdown, suppresses confirmed missing files and restores only automatic documents", () => {
    const cwd = "C:\\Work";
    const source = deriveThreadDocumentSource(
      [],
      [checkpoint(firstRun, 1, [file("Notes.MD", "added")])],
      cwd,
    );
    const id = "markdown:notes.md";
    const observed = reconcileThreadDocumentPreferences(
      EMPTY_THREAD_DOCUMENT_PREFERENCES,
      source,
      cwd,
    );
    const removed = setThreadDocumentState(observed, id, "removed", cwd);
    const current = {
      ...removed,
      added: ["scripts/Run.ts"],
      pinned: ["file:scripts/run.ts"],
      order: ["file:scripts/run.ts", id],
    };
    const groups = groupThreadDocuments(source.documents, current, cwd);
    expect(threadDocumentCheckPaths(groups, current, cwd)).toEqual(["scripts/Run.ts", "notes.md"]);

    const status = {
      missing: ["./NOTES.MD", "scripts/run.ts", "C:/Work/unsafe.md", "../unsafe.md"],
      present: [],
    };
    const missing = applyThreadDocumentFileStatus(current, status, cwd);
    expect(missing).toMatchObject({
      pinned: [],
      removed: [],
      added: [],
      missing: ["NOTES.MD", "scripts/run.ts"],
    });
    expect(missing.order).toBeUndefined();
    expect(applyThreadDocumentFileStatus(missing, status, cwd)).toBe(missing);
    expect(reconcileThreadDocumentPreferences(missing, source, cwd)).toBe(missing);
    const empty = groupThreadDocuments(source.documents, missing, cwd);
    expect(empty).toEqual({ primary: [], more: [] });
    expect(threadDocumentCheckPaths(empty, missing, cwd)).toEqual(["NOTES.MD", "scripts/run.ts"]);

    const reappeared = applyThreadDocumentFileStatus(
      missing,
      { missing: [], present: ["notes.md", "SCRIPTS/Run.ts"] },
      cwd,
    );
    expect(reappeared.missing).toBeUndefined();
    expect(isThreadDocumentPreferencesEmpty(reappeared)).toBe(false);
    expect(groupThreadDocuments(source.documents, reappeared, cwd).primary).toEqual(
      source.documents,
    );
    expect(addThreadDocumentFile(missing, "notes.md", cwd).missing).toEqual(["scripts/run.ts"]);

    const later = deriveThreadDocumentSource(
      [],
      [checkpoint(secondRun, 2, [file("Notes.MD", "added")])],
      cwd,
    );
    const written = reconcileThreadDocumentPreferences(missing, later, cwd);
    expect(written.missing).toEqual(["scripts/run.ts"]);
    expect(groupThreadDocuments(later.documents, written, cwd).primary).toEqual(later.documents);
  });

  it("clears all references when a manually added non-Markdown file is removed", () => {
    const cwd = "/work/project";
    const path = "scripts/Run";
    const id = `file:${path}`;
    const added = addThreadDocumentFile(EMPTY_THREAD_DOCUMENT_PREFERENCES, path, cwd);
    const pinned = setThreadDocumentState(added, id, "pinned", cwd);
    expect(groupThreadDocuments([], pinned, cwd).primary[0]?.id).toBe(id);
    const removed = setThreadDocumentState(pinned, id, "removed", cwd);
    expect(removed).toEqual(EMPTY_THREAD_DOCUMENT_PREFERENCES);
    expect(groupThreadDocuments([], removed, cwd)).toEqual({ primary: [], more: [] });
    expect(addThreadDocumentFile(removed, path, cwd)).toEqual(added);
  });

  it("stores only the attachment ID, keeps duplicate additions in place, and clears all references on removal", () => {
    const attachment = fileAttachment("report", "report.txt");
    const id = "attachment:report";
    const message = row({
      ...base("uploaded-report", 1),
      type: "user_message",
      messageId: MessageId.make("uploaded-report"),
      createdBy: "user",
      creationSource: "web",
      inputIntent: "turn_start",
      text: "",
      attachments: [attachment],
    });
    const added = addThreadDocumentAttachment(EMPTY_THREAD_DOCUMENT_PREFERENCES, attachment.id);
    const withFile = addThreadDocumentFile(added, "report.txt", null);
    expect(encodePreferences(withFile)).toEqual({
      pinned: [],
      removed: [],
      added: ["report.txt", id],
    });
    expect(addThreadDocumentAttachment(withFile, attachment.id)).toBe(withFile);

    const duplicate = { ...withFile, added: [...withFile.added, id] };
    expect(groupThreadDocuments([], duplicate, null, [message, message]).primary).toEqual([
      {
        kind: "file",
        id: "file:report.txt",
        path: "report.txt",
        title: "report.txt",
        updatedAt: null,
      },
      { kind: "attachment", id, title: "report.txt", attachment, updatedAt: time(1) },
    ]);

    const otherDocuments = [5, 4, 3, 2].map(markdownDocument);
    const groups = groupThreadDocuments(
      otherDocuments,
      { ...duplicate, pinned: otherDocuments.map(({ id }) => id) },
      "C:\\Work",
      [message],
    );
    expect(groups.more[0]?.id).toBe(id);
    expect(threadDocumentDirectories(groups, "C:\\Work")).toEqual(
      new Map([["file:report.txt", "./"]]),
    );
    const nested = addThreadDocumentFile(duplicate, "docs/Report.txt", "C:\\Work");
    expect(
      threadDocumentDirectories(
        groupThreadDocuments([], nested, "C:\\Work", [message]),
        "C:\\Work",
      ),
    ).toEqual(
      new Map([
        ["file:report.txt", "./"],
        ["file:docs/report.txt", "docs/"],
      ]),
    );
    const attachmentRemoved = setThreadDocumentState(duplicate, id, "removed");
    expect(
      threadDocumentDirectories(groupThreadDocuments([], attachmentRemoved, null, [message]), null)
        .size,
    ).toBe(0);

    const pinned = setThreadDocumentState(duplicate, id, "pinned");
    expect(groupThreadDocuments([], pinned, null, [message]).primary[0]?.id).toBe(id);
    const removed = setThreadDocumentState(pinned, id, "removed");
    expect(removed).toEqual({ pinned: [], removed: [], added: ["report.txt"] });
    expect(groupThreadDocuments([], removed, null, [message]).primary.map(({ id }) => id)).toEqual([
      "file:report.txt",
    ]);
  });

  it("resolves only explicitly added files in loaded local message rows", () => {
    const local = fileAttachment("local", "answer.txt");
    const foreign = fileAttachment("foreign", "other.txt");
    const unselected = fileAttachment("unselected", "extra.txt");
    const message = row({
      ...base("answer", 2),
      type: "assistant_message",
      messageId: MessageId.make("answer"),
      streaming: false,
      attachments: [
        local,
        unselected,
        { type: "image", id: "image", name: "image.png", mimeType: "image/png", sizeBytes: 10 },
      ],
    });
    const inherited = row(
      {
        ...base("inherited-answer", 3),
        type: "assistant_message",
        messageId: MessageId.make("inherited-answer"),
        threadId: ThreadId.make("other-thread"),
        streaming: false,
        attachments: [foreign],
      },
      "inherited",
    );
    const preferences = {
      ...EMPTY_THREAD_DOCUMENT_PREFERENCES,
      added: ["attachment:foreign", "attachment:missing", "attachment:image", "attachment:local"],
    };

    expect(groupThreadDocuments([], preferences, null, [inherited])).toEqual({
      primary: [],
      more: [],
    });
    expect(groupThreadDocuments([], preferences, null, [inherited, message])).toEqual({
      primary: [
        {
          kind: "attachment",
          id: "attachment:local",
          title: local.name,
          attachment: local,
          updatedAt: time(2),
        },
      ],
      more: [],
    });
  });

  it("migrates hidden preferences and round-trips optional document order", () => {
    const legacy = { pinned: ["plan:rollout"], hidden: ["markdown:old.md"] };
    const migrated = { pinned: ["plan:rollout"], removed: ["markdown:old.md"], added: [] };
    const current = { pinned: [], removed: [], added: ["Makefile"] };
    const order = ["plan:rollout", "file:Makefile"];
    const sorted = { ...current, order };

    expect(decodeThreadDocumentPreferencesByKey({ old: legacy, current, sorted })).toEqual(
      Option.some({ old: migrated, current, sorted }),
    );
    expect(encodePreferences(decodePreferences(legacy))).toEqual(migrated);
    expect(encodePreferences(decodePreferences(current))).toEqual(current);
    const encoded = encodePreferences(sorted);
    expect(encoded).toEqual({ ...current, order });
    expect(decodePreferences(encoded)).toEqual(sorted);
  });
});

describe("threadDocumentFilePath", () => {
  it("normalizes workspace and external files on the workspace host", () => {
    const cwd = "/work/project";
    expect(threadDocumentFilePath("/work/project/docs/../Makefile", cwd)).toBe("Makefile");
    expect(threadDocumentFilePath("../Reports/Budget.xlsx", cwd)).toBe("/work/Reports/Budget.xlsx");
    expect(threadDocumentFilePath("/work/project/child/../../outside.ts", cwd)).toBe(
      "/work/outside.ts",
    );
    expect(threadDocumentFilePath("/work/project-neighbor/outside.ts", cwd)).toBe(
      "/work/project-neighbor/outside.ts",
    );
    expect(threadDocumentFilePath("/c:/Work/Project/Notes.md", "C:\\Work\\Project")).toBe(
      "Notes.md",
    );
    expect(threadDocumentFilePath("/D:\\Shared\\Reports\\..\\Budget.xlsx", "C:\\Work")).toBe(
      "D:/Shared/Budget.xlsx",
    );
    expect(threadDocumentFilePath("..\\Budget.xlsx", "C:\\Work\\Project")).toBe(
      "C:/Work/Budget.xlsx",
    );
    expect(threadDocumentFilePath("./assets/cover image.png", null)).toBe("assets/cover image.png");
    expect(threadDocumentFilePath("../outside.ts", null)).toBeNull();
    expect(threadDocumentFilePath("/work/outside.ts", null)).toBeNull();
  });

  it("rejects URLs, network paths, non-host drives and invalid file leaves", () => {
    const cwd = "/work/project";
    for (const path of [
      "",
      "  ",
      "/",
      "//host/share/notes.md",
      "/./\\host\\share/notes.md",
      "D:/Shared/Budget.xlsx",
      "/D:/Shared/Budget.xlsx",
      "https://example.test/notes.md",
      "file:///work/project/notes.md",
      "/work/project",
      "child/",
      "child/.",
      "child/subdir/..",
    ]) {
      expect(threadDocumentFilePath(path, cwd), path).toBeNull();
    }
    expect(addThreadDocumentFile(EMPTY_THREAD_DOCUMENT_PREFERENCES, "../outside.ts", cwd)).toEqual({
      ...EMPTY_THREAD_DOCUMENT_PREFERENCES,
      added: ["/work/outside.ts"],
    });
  });

  it("rejects Windows network paths, device paths, alternate streams and roots", () => {
    expect(threadDocumentFilePath("\\\\host\\share\\file.ts", "\\\\host\\share")).toBeNull();
    for (const path of [
      "\\\\?\\D:\\Shared\\Budget.xlsx",
      "\\\\.\\COM1",
      "/\\host/share/Budget.xlsx",
      "D:/Shared/Budget.xlsx:stream",
      "D:/NUL.txt",
      "D:/Shared/report.xlsx.",
      "/home/user/Budget.xlsx",
      "C:drive-relative.ts",
      "D:/",
      "dir\\NUL.txt",
      "dir\\",
    ]) {
      expect(threadDocumentFilePath(path, "C:\\work"), path).toBeNull();
    }
  });
});
