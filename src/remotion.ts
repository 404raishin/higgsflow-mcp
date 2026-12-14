import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { defaultClips } from "./assemble.js";
import { HOME_DIR } from "./chrome.js";
import { silentFrom } from "./files.js";
import { probe } from "./media.js";
import { setting } from "./names.js";

// Hands finished clips to a Remotion project: copies the media into its public folder and writes one composition whose
// clips and voice lines are separate nodes, so Remotion Studio can move and trim each of them. Titles, motion graphics
// and the render stay in Remotion.

export interface RemotionOptions {
  dir: string;
  name: string;
  remotion_dir?: string;
  clips?: { file: string; from?: number; to?: number }[];
  lines?: { file: string; text: string; at?: number }[];
  music?: string;
  music_volume?: number;
  clip_volume?: number;
  subtitles?: boolean;
  fps?: number;
  size?: string;
}

// The Remotion project is the same one nearly every time, so the last one used is the default.
const REMEMBERED = join(HOME_DIR, "remotion-dir");

function remotionProject(given?: string): string {
  const dir = given ?? setting("REMOTION") ?? (existsSync(REMEMBERED) ? readFileSync(REMEMBERED, "utf8").trim() : "");
  if (!dir) throw new Error("Which Remotion project? Pass remotion_dir, the folder that holds its package.json. It is remembered for next time.");
  const root = resolve(dir);
  const pkg = join(root, "package.json");
  const deps = existsSync(pkg) ? (JSON.parse(readFileSync(pkg, "utf8")) as { dependencies?: Record<string, string> }).dependencies : undefined;
  if (!deps?.remotion) throw new Error(`${root} is not a Remotion project: its package.json does not list "remotion".`);
  return root;
}

// Folder and component names can hold only plain letters here, so a name in another alphabet gets a short code of its own
// instead of sharing "film" with every other one.
const tag = (s: string) => (/[^\x00-\x7f]/.test(s) ? createHash("sha1").update(s.normalize("NFC")).digest("hex").slice(0, 6) : "");
const slug = (s: string) => [s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, ""), tag(s)].filter(Boolean).join("-") || "film";
const componentName = (s: string) => {
  const name = s.split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join("") + tag(s);
  return /^[A-Z]/.test(name) ? name : `Film${name}`;
};
const lit = (v: unknown) => JSON.stringify(v);
const round = (n: number) => Number(n.toFixed(3));

const SUBTITLE = `
// Shows a spoken line a few words at a time. The line's length is split by letters, which is close enough for short
// lines; use word times (flow_transcribe) and the remotion-captions skill when every word has to land exactly.
const Subtitle: React.FC<{ text: string }> = ({ text }) => {
  const frame = useCurrentFrame();
  const { width, height, durationInFrames } = useVideoConfig();
  const words = text.split(/\\s+/);
  const chunks: string[] = [];
  for (let i = 0; i < words.length; i += 5) chunks.push(words.slice(i, i + 5).join(" "));
  const letters = chunks.reduce((n, c) => n + c.length, 0);
  let end = 0;
  const shown = chunks.find((c) => (end += (c.length / letters) * durationInFrames) > frame) ?? chunks[chunks.length - 1];
  return (
    <AbsoluteFill style={{ justifyContent: "flex-end", alignItems: "center", paddingBottom: height * (height > width ? 0.22 : 0.09) }}>
      <div
        style={{
          maxWidth: "84%", textAlign: "center", textWrap: "balance", color: "white", fontFamily: "Arial, sans-serif", fontWeight: 800,
          fontSize: Math.min(width, height) * 0.062, lineHeight: 1.15, WebkitTextStroke: "0.14em black", paintOrder: "stroke fill",
        }}
      >
        {shown}
      </div>
    </AbsoluteFill>
  );
};
`;

// Adds the composition to the project's root file, so it shows in Remotion Studio without anybody editing code. The file
// is the user's: it is only touched when it has the usual shape (a list of compositions inside one fragment), with one
// import and one line added. Answers with what happened; `by_hand` says why nothing was written.
function register(root: string, source: string, id: string): { registered?: string; by_hand?: string } {
  const read = (...names: string[]) => names.map((n) => join(root, "src", n)).find(existsSync);
  const entry = read("index.ts", "index.tsx", "index.js", "index.jsx");
  const entryText = entry ? readFileSync(entry, "utf8") : "";
  const name = entryText.match(/registerRoot\(\s*(\w+)\s*\)/)?.[1];
  const from = name && entryText.match(new RegExp(`import\\s[^;]*\\b${name}\\b[^;]*from\\s*["']\\./([^"']+)["']`))?.[1]?.replace(/\.[jt]sx?$/, "");
  const file = from ? read(`${from}.tsx`, `${from}.jsx`, `${from}.js`) : read("Root.tsx", "Root.jsx");
  if (!file) return { by_hand: "The project's root file (usually src/Root.tsx) was not found." };
  const text = readFileSync(file, "utf8");
  // Comments are blanked, at the same length, so a commented-out composition does not count.
  const code = text.replace(/\/\*[\s\S]*?\*\/|^[ \t]*\/\/.*$/gm, (c) => c.replace(/[^\n]/g, " "));
  if (new RegExp(`<Composition\\b[^>]*component=\\{\\s*${id}\\s*\\}`).test(code)) return { registered: file };
  if (new RegExp(`\\b(?:import|const|function|class)\\b[^;=(]*\\b${id}(?:Config)?\\b|id=["']${id}["']`).test(code)) return { by_hand: `${basename(file)} already uses the name ${id} for something else.` };
  const last = Math.max(code.lastIndexOf("<Composition"), code.lastIndexOf("<Still"), code.lastIndexOf("</Folder>"));
  const closing = /<\/(?:(?:React\.)?Fragment)?>/g;
  closing.lastIndex = Math.max(0, last);
  const end = last < 0 ? undefined : closing.exec(code);
  const imports = [...code.matchAll(/^import\b(?:[^"';]*?\bfrom\s*)?\s*["'][^"'\n]+["'];?/gm)].pop();
  if (!end || closing.exec(code) || !imports || !/\bComposition\b/.test(code.slice(0, last))) return { by_hand: `${basename(file)} does not have the usual list of compositions inside <>...</>.` };
  const nl = text.includes("\r\n") ? "\r\n" : "\n";
  const path = `./${relative(dirname(file), source).replace(/\\/g, "/").replace(/\.tsx$/, "")}`.replace("./../", "../");
  const line = text.lastIndexOf("\n", end.index) + 1;
  const indent = text.slice(line, end.index);
  const own = indent.trim() === "";
  const add = `<Composition component={${id}} {...${id}Config} />`;
  const body = own ? `${text.slice(0, line)}${indent}  ${add}${nl}${text.slice(line)}` : `${text.slice(0, end.index)}${add}${text.slice(end.index)}`;
  const after = imports.index + imports[0].length;
  writeFileSync(file, `${body.slice(0, after)}${nl}import { ${id}, ${id}Config } from "${path}";${body.slice(after)}`, "utf8");
  return { registered: file };
}

export async function toRemotion(o: RemotionOptions) {
  const root = remotionProject(o.remotion_dir);
  const id = componentName(o.name);
  const folder = slug(o.name);
  const found = o.clips?.length ? undefined : defaultClips(o.dir);
  const clips = o.clips?.length ? o.clips : found!.clips.map((file) => ({ file, from: undefined, to: undefined }));
  if (!clips.length) throw new Error(`No clips found in ${o.dir}. Generate or download a clip first, or pass clips.`);
  const infos = await Promise.all(clips.map(async (c) => {
    const m = await probe(c.file);
    return { ...m, duration: m.picture };
  }));
  const lineInfos = await Promise.all((o.lines ?? []).map((l) => probe(l.file, false)));
  if (o.music && !existsSync(o.music)) throw new Error(`File not found: ${o.music}`);

  const fps = o.fps ?? (Math.round(infos[0].fps) || 30);
  const [width, height] = o.size ? o.size.split("x").map(Number) : infos[0].height > infos[0].width ? [1080, 1920] : infos[0].height === infos[0].width ? [1080, 1080] : [1920, 1080];
  const warnings: string[] = found?.left_out.length ? [`Left out, because their place in the film is not known: ${found.left_out.join(", ")}. Pass clips to set the order.`] : [];

  // Rounded down: one frame past the end of a clip shows as a black flash at the cut.
  const shots = clips.map((c, i) => {
    const from = c.from ?? 0;
    const to = Math.min(c.to ?? infos[i].duration, infos[i].duration);
    if (to - from < 1 / fps) throw new Error(`${basename(c.file)}: nothing is left between ${from} s and ${to} s (the clip is ${round(infos[i].duration)} s long).`);
    // Named by position, not after the take: a redone shot (scene-07 for scene-02) then lands on the file the
    // composition already points at.
    return { file: c.file, media: `shot-${String(i + 1).padStart(2, "0")}${extname(c.file)}`, trim: Math.round(from * fps), frames: Math.max(1, Math.floor((to - from) * fps + 0.01)) };
  });
  const frames = shots.reduce((n, s) => n + s.frames, 0);

  let free = 0.3;
  const voice = (o.lines ?? []).map((l, i) => {
    const at = l.at ?? free;
    if (l.at !== undefined && i && at < free - 0.3) warnings.push(`Line ${i + 1} starts at ${at} s, before line ${i} has finished (${round(free - 0.3)} s).`);
    free = at + lineInfos[i].duration + 0.3;
    return { file: l.file, text: l.text, media: `voice-${String(i + 1).padStart(2, "0")}${extname(l.file)}`, start: Math.round(at * fps), frames: Math.ceil(lineInfos[i].duration * fps) };
  });
  const spokenEnd = Math.max(0, ...voice.map((v) => v.start + v.frames));
  if (spokenEnd > frames) warnings.push(`The voice runs ${round((spokenEnd - frames) / fps)} s past the last clip and will be cut off. Add a clip or an end card, or shorten the lines.`);

  const media = join(root, "public", "flow", folder);
  mkdirSync(media, { recursive: true });
  const music = o.music ? `music${extname(o.music)}` : undefined;
  for (const { file, media: name } of [...shots, ...voice]) copyFileSync(file, join(media, name));
  if (o.music && music) copyFileSync(o.music, join(media, music));

  const source = join(root, "src", "videos", folder, `${id}.tsx`);
  const src = (name: string) => `staticFile(${lit(`flow/${folder}/${name}`)})`;
  const subtitles = voice.length > 0 && (o.subtitles ?? true);
  const clipVolume = o.clip_volume ?? (voice.length ? 0.25 : 1);
  // A clip asked for without sound still carries a noise, so it is muted from where it was meant to be silent.
  const volume = (s: (typeof shots)[number]) => {
    const quiet = silentFrom(s.file);
    const frame = quiet === undefined ? s.frames : Math.round(quiet * fps) - s.trim;
    return frame >= s.frames ? `${clipVolume}` : frame <= 1 ? "0" : `(f) => (f < ${frame} ? ${clipVolume} : 0)`;
  };
  const code = `import type React from "react";
import { ${voice.length || music ? "Audio, " : ""}Video } from "@remotion/media";
import { AbsoluteFill, ${voice.length ? "Sequence, " : ""}Series, staticFile${subtitles ? ", useCurrentFrame, useVideoConfig" : ""} } from "remotion";

// Started by higgsflow-mcp's flow_to_remotion, yours to edit from here: running the tool again refreshes the media files and
// never rewrites this one.
export const ${id}Config = { id: ${lit(id)}, durationInFrames: ${frames}, fps: ${fps}, width: ${width}, height: ${height} };
${subtitles ? SUBTITLE : ""}
export const ${id}: React.FC = () => (
  <AbsoluteFill style={{ backgroundColor: "black" }}>
    <Series name="Clips">
${shots
  .map(
    (s, i) => `      <Series.Sequence name=${lit(`Shot ${i + 1}`)} durationInFrames={${s.frames}}>
        <Video src={${src(s.media)}} trimBefore={${s.trim}} volume={${volume(s)}} objectFit="cover" style={{ width: "100%", height: "100%" }} />
      </Series.Sequence>`,
  )
  .join("\n")}
    </Series>
${voice
  .map(
    (v, i) => `    <Sequence name=${lit(`Voice ${i + 1}`)} from={${v.start}} durationInFrames={${v.frames}}>
      <Audio src={${src(v.media)}} />${subtitles ? `\n      <Subtitle text={${lit(v.text)}} />` : ""}
    </Sequence>`,
  )
  .join("\n")}${voice.length ? "\n" : ""}${music ? `    <Audio name="Music" src={${src(music)}} volume={${o.music_volume ?? 0.15}} durationInFrames={${frames}} loop />\n` : ""}  </AbsoluteFill>
);
`;
  const kept = existsSync(source);
  if (!kept) {
    mkdirSync(join(root, "src", "videos", folder), { recursive: true });
    writeFileSync(source, code, "utf8");
  }
  mkdirSync(HOME_DIR, { recursive: true });
  writeFileSync(REMEMBERED, root, "utf8");
  const { registered, by_hand } = register(root, source, id);

  return {
    remotion_dir: root,
    source,
    media,
    composition: { id, durationInFrames: frames, fps, width, height },
    seconds: round(frames / fps),
    ...(registered
      ? { registered }
      : { not_registered: by_hand, register: `import { ${id}, ${id}Config } from "./videos/${folder}/${id}";  ...  <Composition component={${id}} {...${id}Config} />` }),
    ...(kept ? { kept: "The composition file was already there, so only the media was refreshed. If clips were added, removed or changed length, edit that file to match `composition`." } : {}),
    ...(warnings.length ? { warnings } : {}),
    next: registered ? `Open Remotion Studio and choose ${id}.` : "Add `register` to the project's root file, then open it in Remotion Studio.",
  };
}
