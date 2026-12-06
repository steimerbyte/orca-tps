/// <reference types="node" />
// Reads OMP transcripts. Only file tails are read: a session file grows to tens
// of megabytes, and the rate comes from its newest finished request.
import { open, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { newestAssistant, wholeRate, type Sample } from "./tps";

const TAIL_BYTES = 256 * 1024;
/** Second attempt when a large tool result pushed the newest request out of the tail. */
const WIDE_TAIL_BYTES = 4 * 1024 * 1024;
const INDEX_RETRY_MS = 5_000;
const INDEX_MAX_AGE_MS = 60_000;
/** A transcript written inside this window counts as a running session. */
export const ACTIVE_MS = 120_000;

/** The OMP agent directory, the same way the extension derives it. */
export function agentRoot(): string {
	return process.env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), ".omp", "agent");
}

async function readTail(path: string, bytes: number): Promise<string> {
	const handle = await open(path, "r");
	try {
		const { size } = await handle.stat();
		const start = Math.max(0, size - bytes);
		const buffer = Buffer.alloc(size - start);
		await handle.read(buffer, 0, buffer.length, start);
		return buffer.toString("utf8");
	} finally {
		await handle.close();
	}
}

let index = new Map<string, string>();
let indexedAt = 0;

/** Session id -> its own transcript, from the file names under `sessions/`. */
async function buildIndex(): Promise<Map<string, string>> {
	const found = new Map<string, string>();
	const sessions = join(agentRoot(), "sessions");
	let dirs: string[];
	try {
		dirs = await readdir(sessions);
	} catch {
		return found;
	}
	for (const dir of dirs) {
		let names: string[];
		try {
			names = await readdir(join(sessions, dir));
		} catch {
			continue;
		}
		for (const name of names) {
			if (!name.endsWith(".jsonl")) continue;
			found.set(name.slice(name.lastIndexOf("_") + 1, -".jsonl".length), join(sessions, dir, name));
		}
	}
	return found;
}

/** The sessions whose transcript was written inside the idle window; the fallback
 *  when Orca cannot say which sessions run. */
export async function recentlyActive(now: number): Promise<string[]> {
	if (now - indexedAt > INDEX_MAX_AGE_MS) {
		indexedAt = now;
		index = await buildIndex();
	}
	const active: string[] = [];
	for (const [sessionId, path] of index) {
		try {
			if (now - (await stat(path)).mtimeMs < ACTIVE_MS) active.push(sessionId);
		} catch {
			// A transcript removed under us is simply not running.
		}
	}
	return active;
}

/** OMP's rate for the newest finished request in this session's own transcript. */
export async function sessionRate(sessionId: string, now: number): Promise<Sample | undefined> {
	if (!index.has(sessionId) && now - indexedAt > INDEX_RETRY_MS) {
		indexedAt = now;
		index = await buildIndex();
	}
	const main = index.get(sessionId);
	if (!main) return undefined;
	let message = newestAssistant(await readTail(main, TAIL_BYTES));
	if (!message) message = newestAssistant(await readTail(main, WIDE_TAIL_BYTES));
	return message ? wholeRate(message) : undefined;
}
