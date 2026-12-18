import type { ProcessRunOutput } from "../processRunner.ts";

// Fork-only: T3CODE_GIT=off answers every server Git call as if no folder were a repository, so
// T3 Code itself never starts git. Agents and terminals run their own git and are unaffected.
const gitDisabled = process.env.T3CODE_GIT?.trim().toLowerCase() === "off";

export const isDisabledGitCommand = (command: string) =>
  gitDisabled && /(?:^|[\\/])git(?:\.exe)?$/i.test(command);

export const disabledGitOutput = {
  stdout: "",
  stderr: "fatal: not a git repository (or any of the parent directories): .git\n",
  code: 128 as ProcessRunOutput["code"],
  timedOut: false,
  stdoutTruncated: false,
  stderrTruncated: false,
  stdoutInvalidUtf8: false,
  stderrInvalidUtf8: false,
} satisfies ProcessRunOutput;
