// Fork-only: T3CODE_GIT_PASSIVE_STATUS=off stops background Git scans (thread-open reloads,
// HEAD watches, remote polls, turn-end refreshes). Explicit refreshes and Git actions still run.
export const gitPassiveStatusDisabled =
  process.env.T3CODE_GIT_PASSIVE_STATUS?.trim().toLowerCase() === "off";
