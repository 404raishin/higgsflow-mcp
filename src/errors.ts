// Strips ANSI escape sequences and compacts verbose Playwright timeout call logs into readable single-line errors.
const ANSI_RE = /\x1B\[[0-9;?]*[ -/]*[@-~]/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, "");
}

export function cleanError(err: unknown): string {
  const raw = stripAnsi(err instanceof Error ? err.message : String(err)).trim();
  if (!raw) return "Unknown error.";

  // Compact Playwright's multi-line Call log blocks into a short actionable message.
  const callLogIdx = raw.indexOf("\nCall log:");
  if (callLogIdx !== -1) {
    const head = raw.slice(0, callLogIdx).trim();
    const log = raw.slice(callLogIdx);
    const waiting = log.match(/waiting for ([^\n]+)/)?.[1]?.trim();
    if (/Timeout \d+ms exceeded/i.test(head)) {
      const action = head.split(":")[0]?.trim();
      return waiting ? `Timed out waiting for Flow UI (${waiting}).` : `Timed out during Flow UI action (${action || "timeout"}).`;
    }
    return waiting ? `${head} (${waiting})` : head;
  }

  return raw;
}
