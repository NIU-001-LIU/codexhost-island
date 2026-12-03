import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

const profiles = {
  antigravity: { directory: ".gemini", file: "GEMINI.md" },
  pi: { directory: ".pi/agent", variable: "PI_CODING_AGENT_DIR", file: "AGENTS.md" },
  "claude-code": {
    directory: ".claude",
    variable: "CLAUDE_CONFIG_DIR",
    file: "CLAUDE.md",
  },
  "kimi-code": { directory: ".kimi-code", variable: "KIMI_CODE_HOME", file: "AGENTS.md" },
  opencode: { directory: ".config/opencode", variable: "OPENCODE_CONFIG_DIR", xdg: "opencode", file: "AGENTS.md" },
  zcode: { directory: ".zcode", file: "AGENTS.md" },
};
const codexProfile = { directory: ".codex", variable: "CODEX_HOME", file: "AGENTS.md" };
const maxBytes = 128 * 1024;
const bom = Buffer.from([0xef, 0xbb, 0xbf]);
const syncStart = "[PATCH BEGIN]";
const syncEnd = "[PATCH END]";
const syncMarkers = /^(?:\[PATCH (?:BEGIN|END)\]|<!-- (?:BEGIN|END) Island Codex instructions -->)$/gmu;
const syncEndByStart = new Map([
  [syncStart, syncEnd],
  ["<!-- BEGIN Island Codex instructions -->", "<!-- END Island Codex instructions -->"],
]);

function instructionPath(profile) {
  const override = profile.variable && process.env[profile.variable];
  const xdgHome = profile.xdg && process.env.XDG_CONFIG_HOME;
  const directory = override || (xdgHome ? path.join(xdgHome, profile.xdg) : profile.directory);
  return path.resolve(homedir(), directory.replace(/^~[\\/]/u, ""), profile.file);
}

function targetPath({ cli, location = "local" } = {}) {
  if (location !== "local") throw new Error("Use the Island backend on the selected host");
  if (!Object.hasOwn(profiles, cli)) throw new Error("Unknown CLI");
  return instructionPath(profiles[cli]);
}

async function snapshot(filename) {
  const entry = await lstat(filename).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  const resolved = entry ? await realpath(filename) : filename;
  const info = entry?.isSymbolicLink() ? await stat(resolved) : entry;
  if (info && (!info.isFile() || info.size > maxBytes)) {
    throw new Error("Expected a Markdown file no larger than 128 KiB");
  }
  const bytes = info ? await readFile(resolved) : Buffer.alloc(0);
  if (bytes.length > maxBytes) throw new Error("Instruction file exceeds 128 KiB");
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/\r\n/gu, "\n");
  return { filename, resolved, text, bytes, mode: info?.mode };
}

function sameSnapshot(a, b) {
  return a.resolved === b.resolved && a.mode === b.mode && a.bytes.equals(b.bytes);
}

function withCodexInstructions(target, source) {
  const matches = [...target.matchAll(syncMarkers)];
  if (source.match(syncMarkers)) return { invalidSyncBlock: true };
  const body = source.endsWith("\n") ? source : `${source}\n`;
  const block = `${syncStart}\n${body}${syncEnd}`;
  if (matches.length === 0) {
    const separator = !target || target.endsWith("\n\n") ? "" : target.endsWith("\n") ? "\n" : "\n\n";
    return `${target}${separator}${block}\n`;
  }
  const [start, end] = matches;
  if (matches.length !== 2 || syncEndByStart.get(start[0]) !== end[0]) {
    return { invalidSyncBlock: true };
  }
  return target.slice(0, start.index) + block + target.slice(end.index + end[0].length);
}

async function writeInstructions(current, updatedText) {
  if (typeof updatedText !== "string" || Buffer.byteLength(updatedText) > maxBytes) {
    throw new Error("Instruction text must be at most 128 KiB");
  }
  if (updatedText === current.text) return current;

  const text = current.bytes.includes("\r\n") ? updatedText.replace(/\r?\n/gu, "\r\n") : updatedText;
  const content = Buffer.from(text);
  const bytes = current.bytes.subarray(0, bom.length).equals(bom) ? Buffer.concat([bom, content]) : content;
  if (bytes.length > maxBytes) throw new Error("Instruction file exceeds 128 KiB");
  await mkdir(path.dirname(current.resolved), { recursive: true, mode: 0o700 });
  const temporary = `${current.resolved}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, bytes, { flag: "wx", mode: (current.mode ?? 0o600) & 0o777 });
    if (!sameSnapshot(current, await snapshot(current.filename))) return { conflict: true };
    await rename(temporary, current.resolved);
  } finally {
    await rm(temporary, { force: true });
  }
  return snapshot(current.filename);
}

export function activate(ctx) {
  const snapshots = new Map();
  let pending = Promise.resolve();

  function pageState(current) {
    const previous = snapshots.get(current.filename);
    const revision = previous && sameSnapshot(previous, current) ? previous.revision : randomUUID();
    snapshots.set(current.filename, { ...current, revision });
    return { filename: current.filename, text: current.text, revision };
  }

  async function save(input, sync) {
    const current = await snapshot(targetPath(input));
    const previous = snapshots.get(current.filename);
    if (!previous || input.revision !== previous.revision || !sameSnapshot(previous, current)) {
      return { conflict: true };
    }
    let updated = input.text;
    if (sync) {
      const source = await snapshot(instructionPath(codexProfile));
      if (source.mode === undefined) return { codexMissing: true };
      if (!source.text.trim()) return { codexEmpty: true };
      if (source.resolved === current.resolved) return { alreadyShared: true };
      updated = withCodexInstructions(current.text, source.text);
      if (typeof updated !== "string") return updated;
    }
    const result = await writeInstructions(current, updated);
    return result.conflict ? result : pageState(result);
  }

  ctx.handle("instructions.profiles", async () => Object.keys(profiles));
  for (const [method, run] of [
    ["read", async (input) => pageState(await snapshot(targetPath(input)))],
    ["save", (input) => save(input, false)],
    ["sync", (input) => save(input, true)],
  ]) {
    ctx.handle(`instructions.${method}`, (input) => {
      const operation = pending.then(() => run(input));
      pending = operation.catch(() => undefined);
      return operation;
    });
  }
}
