/**
 * Jira key rules — shared by the main process and the renderer.
 *
 * This module must stay free of `fs`, `path` and `electron` imports so the
 * renderer can import it directly (same constraint as workspaceKeys.ts).
 */

/** A whole string that is exactly one issue key, e.g. `NRPCON-361`. */
export const JIRA_KEY_PATTERN = /^[A-Z][A-Z0-9]+-\d+$/;
