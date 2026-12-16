import { copyFileSync, cpSync, existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, realpathSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";

// A name the user typed, as a file or folder name. Letters of every alphabet stay: when they all became "_", two
// projects with Chinese names shared one folder and overwrote each other. Leading dots go, so ".." stays inside.
// On Windows a name may not end in a dot (it is dropped, so "Film." and "Film" shared a folder), and CON, PRN, AUX, NUL,
// COM1-9 and LPT1-9 (with or without an extension) are devices, not files: a project called "con" could not be saved.
const WIN_DEVICE = /^(con|prn|aux|nul|com[1-9\u00B9\u00B2\u00B3]|lpt[1-9\u00B9\u00B2\u00B3])(\.|$)/i;
export function safeName(name: string, windows = process.platform === "win32"): string {
  let safe = name.normalize("NFC").replace(/[^\p{L}\p{M}\p{N}._-]+/gu, "_").replace(/^\.+/, "");
  if (windows) {
    safe = safe.replace(/\.+$/, "");
    if (WIN_DEVICE.test(safe)) safe = `_${safe}`;
  }
  return safe || "_";
}

// The name of a film made here. Names like scene-03 belong to takes, which a film must never replace.
export function filmName(name: string): string {
  const stem = safeName(name).replace(/\.mp4$/i, "");
  if (/^(scene|clip|edit|shot|extend|narration)-\d+(-v\d+)?$/i.test(stem)) throw new Error(`"${stem}" is the name of a take. Give the film another output_name.`);
  return stem;
}

// The same file, however its path was written (Windows takes either slash and any case).
export const samePath = (a: string, b: string) => resolve(a).toLowerCase() === resolve(b).toLowerCase();

// True when `file` lies somewhere below `dir` (not `dir` itself). relative() takes either slash on Windows and comes back
// absolute for another drive. A name that only starts with two dots ("..draft.mp4") is still inside: a plain
// startsWith("..") refused it.
export function isInside(dir: string, file: string): boolean {
  const rel = relative(resolve(dir), resolve(file));
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

// Like isInside, but follows links on both sides first, so a link inside the folder that points elsewhere (or a Windows
// path that only reads as inside, such as one with a trailing dot or space) is judged by where it really leads.
// `file` must exist; a folder that does not exist yet is compared as written.
export function isReallyInside(dir: string, file: string): boolean {
  const real = (p: string) => {
    try {
      return realpathSync.native(p);
    } catch {
      return resolve(p);
    }
  };
  let target: string;
  try {
    target = realpathSync.native(file);
  } catch {
    return false;
  }
  return isInside(real(dir), target);
}

// "final.mp4", or "final-2.mp4" and so on when that name is taken.
export function freeName(file: string): string {
  const ext = extname(file);
  for (let i = 1, name = file; ; name = `${file.slice(0, file.length - ext.length)}-${++i}${ext}`) if (!existsSync(name)) return name;
}

// The films folder can be on another drive, where a rename is refused: the file (or a whole folder) is copied over and
// the original removed only once the copy is complete.
export function move(from: string, to: string): void {
  try {
    renameSync(from, to);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EXDEV") throw err;
    // Copied beside and renamed into place, so a full disk halfway leaves no broken take under the real name.
    const part = `${to}.part`;
    try {
      if (statSync(from).isDirectory()) cpSync(from, part, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true });
      else copyFileSync(from, part);
      renameSync(part, to);
    } catch (copyErr) {
      rmSync(part, { recursive: true, force: true });
      throw copyErr;
    }
    rmSync(from, { recursive: true, force: true });
  }
}

const sameBytes = (a: string, b: string) => statSync(a).size === statSync(b).size && readFileSync(a).equals(readFileSync(b));

// The very same file on disk, also when the two names differ only in case on a Mac or a PC.
function sameFile(a: string, b: string): boolean {
  try {
    const x = statSync(a);
    const y = statSync(b);
    return x.dev === y.dev && x.ino === y.ino && x.ino !== 0;
  } catch {
    return false;
  }
}

// Moves a take onto its name without ever replacing another one: what Flow made cost credits. Fetching the same file
// again changes nothing.
export function keepTake(made: string, file: string): string {
  // Already under that name: comparing it with itself found "the same bytes" and deleted the only copy.
  if (resolve(made) === resolve(file) || sameFile(made, file)) return file;
  if (existsSync(file) && sameBytes(made, file)) {
    rmSync(made, { force: true });
    return file;
  }
  const free = freeName(file);
  move(made, free);
  return free;
}

// Clips that were asked for without sound, and from which second on: Flow leaves a faint noise in them, or loud birdsong,
// so a film mutes that part. Noted beside the clips instead of changing the files. The size goes with it, so a later
// file of the same name is not taken for the silent one.
type SilentNotes = Record<string, { from: number; size: number }>;
const silentFile = (clip: string) => join(dirname(resolve(clip)), ".silent-clips.json");
function silentNotes(clip: string): SilentNotes {
  try {
    return JSON.parse(readFileSync(silentFile(clip), "utf8")) as SilentNotes;
  } catch {
    return {};
  }
}
export function markSilent(clip: string, from = 0): void {
  writeFileSync(silentFile(clip), JSON.stringify({ ...silentNotes(clip), [basename(clip)]: { from, size: statSync(clip).size } }, null, 2));
}
export function silentFrom(clip: string): number | undefined {
  const note = silentNotes(clip)[basename(clip)];
  return note && statSync(clip).size === note.size ? note.from : undefined;
}

// Moves a finished file onto its name. Windows refuses to replace a film that is open in a player; the new one then gets
// the next free name instead of being lost.
export function putInPlace(made: string, file: string): string {
  try {
    move(made, file);
    return file;
  } catch (err) {
    if (!existsSync(file)) throw err;
    const free = freeName(file);
    move(made, free);
    return free;
  }
}
