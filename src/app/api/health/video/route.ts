import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { json } from "@/server/http";
import { compressor, wasmFfmpegCandidates } from "@/server/compress";

// Can this server compress videos itself? (Some hosts don't allow running programs.) Answers only
// yes/no, nothing private: used to choose where reels are compressed (server or phone).
export const dynamic = "force-dynamic";

function canRun(cmd: string, args: string[]) {
  try {
    const r = spawnSync(cmd, args, { timeout: 8000, encoding: "utf8" });
    return { ok: r.status === 0, error: r.error ? String((r.error as NodeJS.ErrnoException).code ?? r.error.message) : r.status === 0 ? null : `exit ${r.status}` };
  } catch (e) {
    return { ok: false, error: String((e as Error).message).slice(0, 80) };
  }
}

/** Whether a program placed in this folder can run (some hosts mount folders without "exec"). */
function canRunFrom(dir: string) {
  let d = "";
  try {
    d = mkdtempSync(join(dir, "nn-exec-"));
    const f = join(d, "probe.sh");
    writeFileSync(f, "#!/bin/sh\necho ok\n");
    chmodSync(f, 0o755);
    return canRun(f, []);
  } catch (e) {
    return { ok: false, error: String((e as Error).message).slice(0, 80) };
  } finally {
    if (d) rmSync(d, { recursive: true, force: true });
  }
}

export async function GET() {
  const ffmpeg = canRun("ffmpeg", ["-version"]);
  const how = compressor();
  return json({
    ffmpeg,
    compressionReady: !!how,
    compressWith: !how ? null : how.kind === "wasm" ? "wasm" : how.bin.includes("@ffmpeg-installer") ? "bundled" : "system",
    bundledInstalled: existsSync(join(process.cwd(), "node_modules", "@ffmpeg-installer", "linux-x64", "ffmpeg")),
    // Where the app runs and where it looked for the WebAssembly ffmpeg (folders only, nothing private).
    appFolderHasModules: existsSync(join(process.cwd(), "node_modules")),
    wasmLookedIn: wasmFfmpegCandidates().map((d) => ({ d: d.replace(/^.*?(node_modules)/, "…/$1"), found: existsSync(join(d, "ffmpeg-core.wasm")) })),
    execInTmp: canRunFrom(tmpdir()),
    execInApp: canRunFrom(process.cwd()),
    arch: process.arch,
    platform: process.platform,
  });
}
