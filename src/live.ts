/// <reference types="node" />
// Reads the tok/s rate the OMP extension publishes per session into <root>/tps.
// The number is OMP's own token-rate meter; a missing, unreadable or broken file
// means "nothing published", never an error.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { agentRoot } from "./sessions";
import { parseCounter, type Counter } from "./tps";

/** Session id -> its last published counter, or undefined while its meter had no reading. */
export async function publishedCounters(): Promise<Map<string, Counter | undefined>> {
	const counters = new Map<string, Counter | undefined>();
	const dir = join(agentRoot(), "tps");
	let names: string[];
	try {
		names = await readdir(dir);
	} catch {
		return counters; // no counter directory: the extension is not loaded
	}
	for (const name of names) {
		if (!name.endsWith(".json")) continue;
		try {
			const counter = parseCounter(await readFile(join(dir, name), "utf8"));
			if (counter && typeof counter.rate === "number") counters.set(counter.sessionId, counter);
		} catch {
			// a counter caught mid-rename is read again on the next tick
		}
	}
	return counters;
}
