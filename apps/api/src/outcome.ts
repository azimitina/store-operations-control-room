// How an action ends.
// ok: the change was made. stale: the world changed. invalid: the proposal itself is wrong
export type Outcome = { result: "ok" } | { result: "stale" | "invalid"; reason: string };

export const stale = (reason: string): Outcome => ({ result: "stale", reason });
export const invalid = (reason: string): Outcome => ({ result: "invalid", reason });