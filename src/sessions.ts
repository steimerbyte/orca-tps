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
/** The head of a transcript holds the session title and its first message. */
const HEAD_BYTES = 256 * 1024;
const INDEX_RETRY_MS = 5_000;
const INDEX_MAX_AGE_MS = 60_000;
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

/** The first `bytes` of a file — the session title and first message live at the front. */
async function readHead(path: string, bytes: number): Promise<string> {
	const handle = await open(path, "r");
	try {
		const buffer = Buffer.alloc(bytes);
		await handle.read(buffer, 0, bytes, 0);
		return buffer.toString("utf8");
	} finally {
		await handle.close();
	}
}

let index = new Map<string, SessionEntry>();
let indexedAt = 0;

/** What the index knows about one session: where its transcript is, and its role. */
interface SessionEntry {
	path: string;
	/** Bot: its cwd is an Orca bot home. Subagent: its transcript lives inside the
	 *  parent's directory. Main: any other top-level session. */
	role: "bot" | "subagent" | "main";
}

/** Session id -> its transcript and role, from the file names under `sessions/`. */
async function buildIndex(): Promise<Map<string, SessionEntry>> {
	const found = new Map<string, SessionEntry>();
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
			const path = join(sessions, dir, name);
			if (name.endsWith(".jsonl")) {
				const id = name.slice(name.lastIndexOf("_") + 1, -".jsonl".length);
				found.set(id, { path, role: await roleOf(path) });
				continue;
			}
			// A subagent directory: one transcript per agent, named after the agent.
			let children: string[];
			try {
				children = await readdir(path);
			} catch {
				continue;
			}
			for (const child of children) {
				if (!child.endsWith(".jsonl")) continue;
				const childPath = join(path, child);
				const id = await subagentSessionId(childPath);
				if (id) found.set(id, { path: childPath, role: "subagent" });
			}
		}
	}
	return found;
}

/** A top-level session's role: a bot when its cwd is an Orca bot home, else main. */
async function roleOf(path: string): Promise<SessionEntry["role"]> {
	try {
		const head = await readHead(path, 4096);
		for (const line of head.split("\n")) {
			if (!line.includes('"type":"session"')) continue;
			const entry = JSON.parse(line) as { type?: string; cwd?: string };
			if (entry.type === "session" && typeof entry.cwd === "string" && entry.cwd.includes("/.orca/bots/")) {
				return "bot";
			}
		}
	} catch {
		// an unreadable transcript is treated as main
	}
	return "main";
}

/** The session id a subagent transcript records, read from its head. */
async function subagentSessionId(path: string): Promise<string | undefined> {
	try {
		const head = await readHead(path, 4096);
		for (const line of head.split("\n")) {
			if (!line.includes('"type":"session"')) continue;
			const entry = JSON.parse(line) as { type?: string; id?: string };
			if (entry.type === "session" && typeof entry.id === "string" && entry.id) return entry.id;
		}
	} catch {
		// an unreadable transcript simply has no id
	}
	return undefined;
}

/** The sessions whose transcript was written inside the idle window; the fallback
 *  when Orca cannot say which sessions run. */
export async function recentlyActive(now: number): Promise<string[]> {
	if (now - indexedAt > INDEX_MAX_AGE_MS) {
		indexedAt = now;
		index = await buildIndex();
	}
	const active: string[] = [];
	for (const [sessionId, entry] of index) {
		try {
			if (now - (await stat(entry.path)).mtimeMs < ACTIVE_MS) active.push(sessionId);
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
	const entry = index.get(sessionId);
	if (!entry) return undefined;
	let message = newestAssistant(await readTail(entry.path, TAIL_BYTES));
	if (!message) message = newestAssistant(await readTail(entry.path, WIDE_TAIL_BYTES));
	return message ? wholeRate(message) : undefined;
}

/** The directory a session runs in: the last segment of its cwd, read from the
 *  transcript head. Undefined when it is not indexed or has no cwd. */
export async function sessionDir(sessionId: string): Promise<string | undefined> {
	if (!index.has(sessionId)) {
		index = await buildIndex();
		indexedAt = Date.now();
	}
	const entry = index.get(sessionId);
	if (!entry) return undefined;
	try {
		const head = await readHead(entry.path, 4096);
		for (const line of head.split("\n")) {
			if (!line.includes('"type":"session"')) continue;
			const parsed = JSON.parse(line) as { type?: string; cwd?: string };
			if (parsed.type === "session" && typeof parsed.cwd === "string" && parsed.cwd) {
				const segments = parsed.cwd.split("/").filter(Boolean);
				return segments[segments.length - 1];
			}
		}
	} catch {
		// an unreadable transcript simply has no directory
	}
	return undefined;
}

/** The session's role: bot, subagent or main. Undefined when it is not indexed. */
export async function sessionRole(sessionId: string): Promise<"bot" | "subagent" | "main" | undefined> {
	if (!index.has(sessionId)) {
		index = await buildIndex();
		indexedAt = Date.now();
	}
	return index.get(sessionId)?.role;
}
