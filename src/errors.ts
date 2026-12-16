// Strips ANSI escape sequences and compacts verbose Playwright timeout call logs into readable single-line errors.
const ANSI_RE = /\x1B\[[0-9;?]*[ -/]*[@-~]/g;
// A stack frame some libraries copy into the message itself: "    at fn (file:///.../dist/x.js:12:3)". It says where in
// this server something broke, which the AI app cannot act on, and it carries the install path.
const STACK_LINE = /^\s+at (?:async )?\S.*(?:\((?:.*:\d+:\d+|index \d+|native|<anonymous>)\)|:\d+:\d+)$/;
// Playwright appends a block of browser logs between rows of "=" signs.
const LOG_BLOCK = /\n?=+ logs =+\n[\s\S]*?(?:\n=+(?=\n|$)|$)/g;
// Long enough for any message the tools write; anything longer is a dump.
const MAX_LENGTH = 1500;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, "");
}

const shorten = (text: string) => (text.length > MAX_LENGTH ? `${text.slice(0, MAX_LENGTH - 1).trimEnd()}…` : text);

export function cleanError(err: unknown): string {
  const raw = stripAnsi(err instanceof Error ? err.message : String(err))
    .replace(LOG_BLOCK, "")
    .split("\n")
    .filter((line) => !STACK_LINE.test(line))
    .join("\n")
    .trim();
  if (!raw) return "Unknown error.";

  // Compact Playwright's multi-line Call log blocks into a short actionable message.
  const callLogIdx = raw.indexOf("\nCall log:");
  if (callLogIdx !== -1) {
    const head = raw.slice(0, callLogIdx).trim();
    const log = raw.slice(callLogIdx);
    const waiting = log.match(/waiting for ([^\n]+)/)?.[1]?.trim();
    if (/Timeout \d+ms exceeded/i.test(head)) {
      const action = head.split(":")[0]?.trim();
      return shorten(waiting ? `Timed out waiting for Flow UI (${waiting}).` : `Timed out during Flow UI action (${action || "timeout"}).`);
    }
    return shorten(waiting ? `${head} (${waiting})` : head);
  }

  return shorten(raw);
}
