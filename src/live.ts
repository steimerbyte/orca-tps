/// <reference types="node" />
// Reads the tok/s rate the OMP extension publishes per session into <root>/tps.
// The number is OMP's own token-rate meter; a missing, unreadable or broken file
// means "nothing published", never an error.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { agentRoot } from "./sessions";
import { parseCounter } from "./tps";

/** Session id -> OMP's published rate; undefined while its meter had no reading. */
export async function publishedRates(): Promise<Map<string, number | undefined>> {
	const rates = new Map<string, number | undefined>();
	const dir = join(agentRoot(), "tps");
	let names: string[];
	try {
		names = await readdir(dir);
	} catch {
		return rates; // no counter directory: the extension is not loaded
	}
	for (const name of names) {
		if (!name.endsWith(".json")) continue;
		try {
			const counter = parseCounter(await readFile(join(dir, name), "utf8"));
			if (counter) rates.set(counter.sessionId, typeof counter.rate === "number" ? counter.rate : undefined);
		} catch {
			// a counter caught mid-rename is read again on the next tick
		}
	}
	return rates;
}
