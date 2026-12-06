/// <reference types="node" />
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, test } from "orca/testing";
import { publishedCounters } from "./live";

const NOW = 1_796_417_000_000;

const counter = (sessionId: string, rate: number | null, ts: number): string => JSON.stringify({ sessionId, rate, ts });

async function withAgentRoot<T>(root: string, run: () => Promise<T>): Promise<T> {
	const previous = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = root;
	try {
		return await run();
	} finally {
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
	}
}

/** Runs `write` against an empty <root>/tps directory. */
async function withCounters(run: (write: (name: string, body: string) => Promise<void>) => Promise<void>): Promise<void> {
	const root = await mkdtemp(join(tmpdir(), "orca-tps-"));
	try {
		await withAgentRoot(root, async () => {
			await mkdir(join(root, "tps"), { recursive: true });
			await run((name, body) => writeFile(join(root, "tps", name), body));
		});
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}

test("a missing counter directory means no live numbers", async () => {
	const counters = await withAgentRoot(join(tmpdir(), "orca-tps-does-not-exist"), () => publishedCounters());
	assert.equal(counters.size, 0);
});

test("a broken counter file is skipped, a valid one is OMP's number", async () => {
	await withCounters(async write => {
		await write("broken.json", "{not json");
		await write("empty.json", "");
		await write("s1.json", counter("s1", 87.3, NOW));
		const counters = await publishedCounters();
		assert.equal(counters.size, 1);
		assert.equal(counters.get("s1")?.rate, 87.3);
		assert.equal(counters.get("s1")?.ts, NOW);
	});
});

test("a meter without a reading leaves the session unmeasured, not at zero", async () => {
	await withCounters(async write => {
		await write("s2.json", counter("s2", null, NOW));
		const counters = await publishedCounters();
		// A null reading is "no reading": the session is absent, so the worker
		// falls back to the transcript instead of showing zero.
		assert.equal(counters.has("s2"), false);
	});
});
