import "./isolate.mjs";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { assemble } from "../dist/assemble.js";
import { markSilent } from "../dist/files.js";
import { contactSheet } from "../dist/inspect.js";
import { FFMPEG, run } from "../dist/media.js";
import { cropPhoto } from "../dist/photo.js";
import { presenter } from "../dist/presenter.js";
import { toRemotion } from "../dist/remotion.js";

test("flow_presenter shrink keeps presenter visible inside ring (no solid yellow blob) + flow_contact_sheet + remotion TS + assemble warning", async () => {
  const work = mkdtempSync(join(tmpdir(), "flow-wave4-"));
  try {
    const presClip = join(work, "presenter.mp4");
    const bgClip = join(work, "bg.mp4");
    const voFile = join(work, "vo.wav");

    // Bright blue presenter video with sine-wave audio, dark gray background video
    await run(FFMPEG, [
      "-v", "error", "-y",
      "-f", "lavfi", "-i", "color=c=#1E64FF:s=640x360:d=3:r=24",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=3",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", presClip,
    ]);
    await run(FFMPEG, [
      "-v", "error", "-y",
      "-f", "lavfi", "-i", "color=c=#202020:s=640x360:d=3:r=24",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", bgClip,
    ]);
    await run(FFMPEG, [
      "-v", "error", "-y",
      "-f", "lavfi", "-i", "sine=frequency=660:duration=1.5",
      "-c:a", "pcm_s16le", voFile,
    ]);

    // 1. Test flow_presenter with shrink=0.5 and bright yellow ring (#FFD166)
    const outDir = join(work, "out");
    const res = await presenter({
      presenter: presClip,
      dir: outDir,
      output_name: "shrink-check",
      size: "640x360",
      corner: { position: "bottom-right", size: 0.36, ring_color: "#FFD166" },
      segments: [
        { from: 0, to: 1.0, layout: "full" },
        { from: 1.0, to: 2.5, layout: "corner", background: { clip: bgClip, from: 0 }, shrink: 0.5 },
      ],
    });
    assert.ok(existsSync(res.output));

    // Extract mid-transition frame at t = 1.25s (from + shrink/2) as raw RGB24 to verify center of shrinking box is BLUE, not yellow!
    const rawRgb = join(work, "mid.rgb");
    await run(FFMPEG, [
      "-v", "error", "-y", "-ss", "1.25", "-i", res.output,
      "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", rawRgb,
    ]);
    const buf = readFileSync(rawRgb);
    assert.equal(buf.length, 640 * 360 * 3);
    // At t=0.5 of shrink (ease(0.5)=0.5), the shrinking box center is roughly around (x=425, y=225) in 640x360.
    // Count clearly blue pixels (B > 180, R < 100) vs yellow pixels (R > 200, G > 170, B < 140) across the frame:
    // A healthy shrinking presenter has thousands of blue pixels and only a thin ring of yellow pixels.
    let bluePx = 0;
    let yellowPx = 0;
    for (let i = 0; i < buf.length; i += 3) {
      const r = buf[i], g = buf[i + 1], b = buf[i + 2];
      if (b > 170 && r < 100) bluePx++;
      if (r > 200 && g > 170 && b < 140) yellowPx++;
    }
    assert.ok(bluePx > 5000, `expected presenter blue pixels inside shrinking box, got ${bluePx} (yellow=${yellowPx})`);
    assert.ok(bluePx > yellowPx * 3, `expected presenter interior (${bluePx}) to dominate thin ring (${yellowPx})`);

    // 2. Test flow_contact_sheet
    const sheet = await contactSheet({ video: res.output, start_seconds: 1.0, seconds: 1.0, fps: 4, columns: 2, rows: 2, tile_width: 320 });
    assert.ok(existsSync(sheet.sheet));
    assert.equal(sheet.grid, "2x2");
    // A sheet may replace an earlier sheet, and nothing else.
    await contactSheet({ video: res.output, output: sheet.sheet });
    const still = join(work, "scene-01.jpg");
    writeFileSync(still, "a saved take");
    const filmBefore = readFileSync(res.output);
    await assert.rejects(() => contactSheet({ video: res.output, output: still }), /left alone/);
    await assert.rejects(() => contactSheet({ video: res.output, output: res.output }), /must end in .jpg/);
    assert.equal(readFileSync(still, "utf8"), "a saved take");
    assert.ok(readFileSync(res.output).equals(filmBefore));

    // 3. Test flow_to_remotion TypeScript React import
    const remotionDir = join(work, "remotion-proj");
    writeFileSync(join(work, "remotion-proj-init"), ""); // ensure work exists
    const { mkdirSync } = await import("node:fs");
    mkdirSync(remotionDir, { recursive: true });
    writeFileSync(join(remotionDir, "package.json"), JSON.stringify({ name: "test-remotion", dependencies: { remotion: "^4.0.0" } }));
    const rem = await toRemotion({ dir: outDir, name: "ShrinkCheck", remotion_dir: remotionDir, clips: [{ file: res.output }] });
    const tsx = readFileSync(rem.source, "utf8");
    assert.match(tsx, /^import type React from "react";/);
    // Without a root file it says what to add; with one it adds itself, once, and leaves the rest of the file alone.
    assert.match(rem.not_registered, /not found/);
    assert.match(rem.register, /<Composition component=\{ShrinkCheck\}/);
    const root = join(remotionDir, "src", "Root.tsx");
    const before = 'import React from "react";\r\nimport {\r\n  Composition,\r\n} from "remotion";\r\n\r\nexport const RemotionRoot: React.FC = () => (\r\n  <>\r\n    {/* <Composition component={ShrinkCheck} /> */}\r\n    <Composition id="Other" component={() => null} durationInFrames={1} fps={30} width={2} height={2} />\r\n  </>\r\n);\r\n';
    writeFileSync(root, before);
    writeFileSync(join(remotionDir, "src", "index.ts"), 'import { registerRoot } from "remotion";\nimport { RemotionRoot } from "./Root";\nregisterRoot(RemotionRoot);\n');
    const again = () => toRemotion({ dir: outDir, name: "ShrinkCheck", remotion_dir: remotionDir, clips: [{ file: res.output }] });
    assert.equal((await again()).registered, root);
    const [imported, listed] = ['import { ShrinkCheck, ShrinkCheckConfig } from "./videos/shrinkcheck/ShrinkCheck";\r\n', "    <Composition component={ShrinkCheck} {...ShrinkCheckConfig} />\r\n"];
    const once = before.replace('from "remotion";\r\n', (m) => m + imported).replace("  </>", (m) => listed + m);
    assert.equal(readFileSync(root, "utf8"), once);
    assert.equal((await again()).registered, root);
    assert.equal(readFileSync(root, "utf8"), once);
    // A root file of another shape is left as it is.
    const odd = 'import { Composition } from "remotion";\nexport const RemotionRoot = () => <Composition id="Other" component={Other} />;\n';
    writeFileSync(root, odd);
    assert.match((await again()).not_registered, /usual list/);
    assert.equal(readFileSync(root, "utf8"), odd);
    // Clips made as silent: muted whole, or from the second the silence was asked for.
    const part = join(outDir, "part.mp4");
    copyFileSync(presClip, part);
    markSilent(presClip);
    markSilent(part, 1);
    const hushed = await toRemotion({ dir: outDir, name: "Hushed", remotion_dir: remotionDir, fps: 24, clips: [{ file: presClip }, { file: part }, { file: res.output }] });
    assert.deepEqual(readFileSync(hushed.source, "utf8").match(/volume=\{[^}]*\}/g), ["volume={0}", "volume={(f) => (f < 24 ? 1 : 0)}", "volume={1}"]);
    for (const dir of [work, outDir]) rmSync(join(dir, ".silent-clips.json"), { force: true });

    // 4. Test flow_assemble double-voice warning
    const film = await assemble({
      dir: outDir,
      clips: [presClip],
      voiceover: voFile,
      clip_volume: 1,
      music_volume: 0.2,
      duck_music: true,
      output_name: "double-voice-test",
      hold_last_frame: false,
    });
    assert.ok(film.warning && /Voiceover is layered.*clip 1 /.test(film.warning), `expected double-voice warning, got: ${film.warning}`);
    // A line that starts after the talking clip has ended lies over nothing.
    const after = await assemble({ dir: outDir, clips: [presClip, presClip], trims: [null, { volume: 0 }], voice_lines: [{ file: voFile, at: 3.3 }], output_name: "voice-after", hold_last_frame: false });
    assert.equal(after.warning, undefined);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("flow_crop_photo turns the photo first, then keeps the box, and never writes over an earlier crop", async () => {
  const work = mkdtempSync(join(tmpdir(), "flow-crop-"));
  try {
    // Lying on its side: a red top half and a blue lower half become left and right once it is turned.
    const photo = join(work, "desk photo.png");
    await run(FFMPEG, ["-v", "error", "-f", "lavfi", "-i", "color=c=red:s=800x1600", "-vf", "drawbox=y=800:w=800:h=800:color=blue:t=fill", "-frames:v", "1", photo]);
    const colour = async (file) => {
      const { stdout } = await run(FFMPEG, ["-v", "error", "-i", file, "-vf", "scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { encoding: "buffer" });
      return stdout[0] > stdout[2] ? "red" : "blue";
    };
    const left = await cropPhoto({ image: photo, turn: 270, width: 0.4 }, join(work, "out"));
    assert.deepEqual([left.width, left.height, await colour(left.photo)], [640, 800, "red"]);
    const other = await cropPhoto({ image: photo, turn: 90, width: 0.25 }, join(work, "out"));
    assert.equal(await colour(other.photo), "blue");
    assert.notEqual(other.photo, left.photo);
    assert.match(other.warning, /400x800/);
    await assert.rejects(cropPhoto({ image: photo, left: 0.5, width: 0.6 }, work), /leaves the picture/);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
