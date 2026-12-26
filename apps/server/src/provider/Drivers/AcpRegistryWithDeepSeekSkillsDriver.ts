import type { ServerProvider, ServerProviderSkill } from "@t3tools/contracts/server";
import { AcpRegistryDriver } from "@t3tools/provider-acp-registry/server/driver";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import { parse } from "yaml";

type AcpConfig = ReturnType<typeof AcpRegistryDriver.defaultConfig>;

const DESKTOP_CLI = /(?:^|\/)@deepseek-ai\/dsh-desktop-host\/lib\/cli\.js$/i;
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;
const MAX_HEADER_BYTES = 32 * 1024;

function isLocalDeepSeekHarness(config: AcpConfig): boolean {
  if (config.source !== "local") return false;
  const command = config.commandPath.replaceAll("\\", "/");
  const executable = command.split("/").at(-1) ?? "";
  const script = config.commandArgs
    .find((arg) => arg !== "--expose-internals")
    ?.replaceAll("\\", "/");
  return (
    /^(?:dsh(?:\.exe|\.cmd)?|deepseek[ -]?harness(?:\.exe)?)$/i.test(executable) ||
    DESKTOP_CLI.test(command) ||
    (/^(?:node|bun|electron)(?:\.exe)?$/i.test(executable) &&
      script !== undefined &&
      DESKTOP_CLI.test(script))
  );
}

function invocationFlag(data: Record<string, unknown>, key: string): boolean | undefined {
  if (!Object.hasOwn(data, key)) return undefined;
  const value = data[key];
  if (typeof value === "boolean") return value;
  if (value === 1 || value === 0) return value === 1;
  if (typeof value === "string") {
    if (/^(?:true|yes|on|1)$/i.test(value)) return true;
    if (/^(?:false|no|off|0)$/i.test(value)) return false;
  }
  throw new TypeError("Invalid skill invocation flag");
}

function parseSkillHeader(
  header: string,
  filePath: string,
  scope: "project" | "user",
): ServerProviderSkill | undefined {
  const yaml = FRONTMATTER.exec(header)?.[1];
  if (yaml === undefined) return undefined;

  try {
    const parsed: unknown = parse(yaml);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
    const data = parsed as Record<string, unknown>;
    const { name } = data;
    const description = typeof data.description === "string" ? data.description.trim() : "";
    if (typeof name !== "string" || !SKILL_NAME.test(name) || !description) return undefined;
    if (Object.hasOwn(data, "modelInvocable") || Object.hasOwn(data, "userInvocable")) {
      return undefined;
    }

    return {
      name,
      description,
      path: filePath,
      scope,
      enabled: true,
      ...(invocationFlag(data, "disable-model-invocation") === true
        ? { userInvocationOnly: true }
        : {}),
      ...(invocationFlag(data, "user-invocable") === false ? { userInvocable: false } : {}),
    };
  } catch {
    return undefined;
  }
}

// Untraced because one workspace scan can read many independent skill headers.
const readSkill = Effect.fnUntraced(
  function* (candidate: string, scope: "project" | "user") {
    const fs = yield* FileSystem.FileSystem;
    const filePath = yield* fs.realPath(candidate);
    const info = yield* fs.stat(filePath);
    if (info.type !== "File") return undefined;
    const file = yield* fs.open(filePath, { flag: "r" });
    const bytes = yield* file.readAlloc(MAX_HEADER_BYTES);
    if (Option.isNone(bytes)) return undefined;
    return parseSkillHeader(new TextDecoder().decode(bytes.value), filePath, scope);
  },
  Effect.scoped,
  Effect.orElseSucceed(() => undefined),
);

const discoverSkills = Effect.fn("DeepSeekHarnessSkills.discover")(function* (
  cwd: string,
  scope: "project" | "user",
  userRoots?: ReadonlyArray<string>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = path.resolve(cwd);
  let root = directory;
  if (scope === "project") {
    while (!(yield* fs.exists(path.join(root, ".git")).pipe(Effect.orElseSucceed(() => false)))) {
      const parent = path.dirname(root);
      if (parent === root) {
        root = directory;
        break;
      }
      root = parent;
    }
  }

  const skills = new Map<string, ServerProviderSkill>();
  for (const [index, namespace] of [".dsh", ".agents"].entries()) {
    const namespaceRoot = userRoots ? userRoots[index] : path.join(root, namespace);
    if (namespaceRoot === undefined || namespaceRoot === "") continue;
    const skillRoot = path.join(namespaceRoot, "skills");
    const entries = yield* fs
      .readDirectoryEntries(skillRoot)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<FileSystem.DirectoryEntry> => []));
    const found = yield* Effect.forEach(
      [...entries].sort((left, right) => left.name.localeCompare(right.name)),
      Effect.fnUntraced(function* (entry: FileSystem.DirectoryEntry) {
        if (entry.name === ".system" && scope === "user" && namespace === ".dsh") return;
        const entryPath = path.join(skillRoot, entry.name);
        const type =
          entry.type === "SymbolicLink" || entry.type === "Unknown"
            ? (yield* fs.stat(entryPath).pipe(Effect.orElseSucceed(() => undefined)))?.type
            : entry.type;
        if (type === "Directory") {
          return yield* readSkill(path.join(entryPath, "SKILL.md"), scope);
        }
        if (type === "File" && entry.name.endsWith(".md")) {
          return yield* readSkill(entryPath, scope);
        }
      }),
      { concurrency: 8 },
    );
    for (const skill of found) {
      if (skill && !skills.has(skill.name)) skills.set(skill.name, skill);
    }
  }
  return [...skills.values()].sort((left, right) => left.name.localeCompare(right.name));
});

function withFallbackSkills<S extends ServerProvider>(
  snapshot: S,
  discovered: ReadonlyArray<ServerProviderSkill>,
): S {
  const names = new Set(snapshot.skills.map((skill) => skill.name.toLowerCase()));
  const fallback = discovered.filter((skill) => {
    if (names.has(skill.name)) return false;
    names.add(skill.name);
    return true;
  });
  return fallback.length === 0
    ? snapshot
    : { ...snapshot, skills: [...snapshot.skills, ...fallback] };
}

export const AcpRegistryWithDeepSeekSkillsDriver: typeof AcpRegistryDriver = {
  ...AcpRegistryDriver,
  create: Effect.fn("AcpRegistryWithDeepSeekSkillsDriver.create")(function* (
    input: Parameters<typeof AcpRegistryDriver.create>[0],
  ) {
    const instance = yield* AcpRegistryDriver.create(input);
    if (!input.enabled || !isLocalDeepSeekHarness(input.config)) return instance;

    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* HostProcess.HomeDirectory;
    const environment = yield* mergeProviderInstanceEnvironment(
      input.environment,
      yield* HostProcess.Environment,
    );
    const windows = (yield* HostProcess.Platform) === "win32";
    const readRoot = (name: string, fallback: string) => {
      const key = windows
        ? Object.keys(environment)
            .sort()
            .find((key) => key.toUpperCase() === name)
        : name;
      const value = key === undefined ? undefined : environment[key];
      if (!value?.trim()) return path.join(home, fallback);
      if (value === "~") return home;
      if (value.startsWith("~/") || value.startsWith("~\\")) {
        return path.join(home, value.slice(2));
      }
      return value;
    };
    const roots = [readRoot("DSH_HOME", ".dsh"), readRoot("DSH_AGENTS_HOME", ".agents")];
    // Relative roots need the session cwd and are omitted from cwd-free snapshots.
    const absoluteRoots = roots.map((root) => (path.isAbsolute(root) ? path.resolve(root) : ""));
    const hasRelativeRoots = absoluteRoots.includes("");
    const [userSkills, invalidateUserSkills] = yield* discoverSkills(
      home,
      "user",
      absoluteRoots,
    ).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.cachedInvalidateWithTTL("1 minute"),
    );
    const withUserSkills = (snapshot: ServerProvider) =>
      userSkills.pipe(Effect.map((skills) => withFallbackSkills(snapshot, skills)));

    return {
      ...instance,
      snapshot: {
        ...instance.snapshot,
        getSnapshot: instance.snapshot.getSnapshot.pipe(Effect.flatMap(withUserSkills)),
        refresh: instance.snapshot.refresh.pipe(Effect.flatMap(withUserSkills)),
        streamChanges: instance.snapshot.streamChanges.pipe(Stream.mapEffect(withUserSkills)),
      },
      invalidateCaches: invalidateUserSkills.pipe(
        Effect.andThen(instance.invalidateCaches ?? Effect.void),
      ),
      // Read the unwrapped native snapshot so project skills can still outrank user skills.
      snapshotForCwd: (cwd: string) =>
        discoverSkills(cwd, "project").pipe(
          Effect.zipWith(
            hasRelativeRoots
              ? discoverSkills(
                  cwd,
                  "user",
                  roots.map((root) => path.resolve(cwd, root)),
                )
              : userSkills,
            (project, user) => [...project, ...user],
          ),
          Effect.zipWith(
            instance.snapshotForCwd?.(cwd) ?? instance.snapshot.getSnapshot,
            (discovered, snapshot) => withFallbackSkills(snapshot, discovered),
          ),
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, path),
        ),
    };
  }),
};
