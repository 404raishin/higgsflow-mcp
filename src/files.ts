import { copyFileSync, existsSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { extname, resolve } from "node:path";

// A name the user typed, as a file or folder name. Letters of every alphabet stay: when they all became "_", two
// projects with Chinese names shared one folder and overwrote each other. Leading dots go, so ".." stays inside.
export const safeName = (name: string) => name.normalize("NFC").replace(/[^\p{L}\p{M}\p{N}._-]+/gu, "_").replace(/^\.+/, "") || "_";

// The name of a film made here. Names like scene-03 belong to takes, which a film must never replace.
export function filmName(name: string): string {
  const stem = safeName(name).replace(/\.mp4$/i, "");
  if (/^(scene|clip|edit|shot|extend|narration)-\d+(-v\d+)?$/i.test(stem)) throw new Error(`"${stem}" is the name of a take. Give the film another output_name.`);
  return stem;
}

// The same file, however its path was written (Windows takes either slash and any case).
export const samePath = (a: string, b: string) => resolve(a).toLowerCase() === resolve(b).toLowerCase();

// "final.mp4", or "final-2.mp4" and so on when that name is taken.
export function freeName(file: string): string {
  const ext = extname(file);
  for (let i = 1, name = file; ; name = `${file.slice(0, file.length - ext.length)}-${++i}${ext}`) if (!existsSync(name)) return name;
}

// The films folder can be on another drive, where a rename is refused.
function move(from: string, to: string): void {
  try {
    renameSync(from, to);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EXDEV") throw err;
    copyFileSync(from, to);
    rmSync(from, { force: true });
  }
}

const sameBytes = (a: string, b: string) => statSync(a).size === statSync(b).size && readFileSync(a).equals(readFileSync(b));

// Moves a take onto its name without ever replacing another one: what Flow made cost credits. Fetching the same file
// again changes nothing.
export function keepTake(made: string, file: string): string {
  if (existsSync(file) && sameBytes(made, file)) {
    rmSync(made, { force: true });
    return file;
  }
  const free = freeName(file);
  move(made, free);
  return free;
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
