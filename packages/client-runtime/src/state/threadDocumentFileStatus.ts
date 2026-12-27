import {
  FILESYSTEM_METADATA_BATCH_LIMIT,
  FILESYSTEM_METADATA_PATH_MAX_LENGTH,
} from "@t3tools/contracts/filesystem";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import {
  isAbsolutePath,
  isNetworkPath,
  isWindowsAbsolutePath,
  resolveWorkspaceFilePath,
  stripSlashPrefixedWindowsDrive,
} from "@t3tools/shared/path";
import * as Effect from "effect/Effect";

import { request } from "../rpc/client.ts";
import { threadDocumentFilePath } from "./threadDocuments.ts";

interface ThreadDocumentFileStatusInput {
  readonly cwd: string;
  readonly paths: readonly string[];
}

interface ThreadDocumentFileStatus {
  readonly missing: readonly string[];
  readonly present: readonly string[];
}

const VERIFY_NULL_METADATA_CONCURRENCY = 3;
const UNKNOWN_STATUS: ThreadDocumentFileStatus = { missing: [], present: [] };

export const readThreadDocumentFileStatus = Effect.fn("ThreadDocuments.readFileStatus")(function* (
  input: ThreadDocumentFileStatusInput,
) {
  const cwd = stripSlashPrefixedWindowsDrive(input.cwd);
  if (
    !isAbsolutePath(cwd) ||
    isNetworkPath(cwd) ||
    /^[a-z]:$/i.test(cwd) ||
    cwd.includes("\0") ||
    cwd !== cwd.trim() ||
    cwd.length > FILESYSTEM_METADATA_PATH_MAX_LENGTH
  ) {
    return UNKNOWN_STATUS;
  }

  const windows = isWindowsAbsolutePath(cwd);
  const byPath = new Map<string, { relativePath: string; absolutePath: string }>();
  for (const path of input.paths) {
    if (path.trim() === "") continue;
    const relativePath = threadDocumentFilePath(path, cwd);
    if (relativePath === null) continue;
    const absolutePath = resolveWorkspaceFilePath(relativePath, cwd);
    if (absolutePath.length > FILESYSTEM_METADATA_PATH_MAX_LENGTH || isNetworkPath(absolutePath))
      continue;
    const key = windows ? relativePath.toLowerCase() : relativePath;
    if (!byPath.has(key)) byPath.set(key, { relativePath, absolutePath });
  }

  const candidates = [...byPath.values()];
  const rootIsDirectory = request(WS_METHODS.filesystemGetMetadata, { paths: [cwd] }).pipe(
    Effect.map(({ entries }) => entries[0]?.kind === "directory"),
    Effect.orElseSucceed(() => false),
  );
  if (candidates.length === 0 || !(yield* rootIsDirectory)) return UNKNOWN_STATUS;

  const missing: string[] = [];
  const present: string[] = [];
  for (let offset = 0; offset < candidates.length; offset += FILESYSTEM_METADATA_BATCH_LIMIT) {
    const batch = candidates.slice(offset, offset + FILESYSTEM_METADATA_BATCH_LIMIT);
    const entries = yield* request(WS_METHODS.filesystemGetMetadata, {
      paths: batch.map(({ absolutePath }) => absolutePath),
    }).pipe(
      Effect.map((result) => result.entries),
      Effect.orElseSucceed(() => []),
    );

    const unconfirmed: string[] = [];
    for (const [index, { relativePath }] of batch.entries()) {
      const entry = entries[index];
      if (entry?.kind === "file") present.push(relativePath);
      else if (entry?.kind === "directory") missing.push(relativePath);
      else if (entry === null) unconfirmed.push(relativePath);
    }

    // The stat RPC also returns null for unreadable or unsupported paths.
    const verified = yield* Effect.forEach(
      unconfirmed,
      (relativePath) =>
        request(WS_METHODS.projectsReadFile, { cwd, relativePath, allowMissing: true }).pipe(
          Effect.option,
        ),
      { concurrency: VERIFY_NULL_METADATA_CONCURRENCY },
    );
    for (const [index, relativePath] of unconfirmed.entries()) {
      const result = verified[index];
      if (result?._tag === "Some") {
        (result.value.exists === false ? missing : present).push(relativePath);
      }
    }
  }

  // A removed worktree also makes allowMissing reads report absence.
  if (missing.length > 0 && !(yield* rootIsDirectory)) return UNKNOWN_STATUS;
  const status: ThreadDocumentFileStatus = { missing, present };
  return status;
});
