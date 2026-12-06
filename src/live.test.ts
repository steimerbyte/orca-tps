/// <reference types="node" />
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, test } from "orca/testing";
import { publishedRates } from "./live";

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
	const rates = await withAgentRoot(join(tmpdir(), "orca-tps-does-not-exist"), () => publishedRates());
	assert.equal(rates.size, 0);
});

test("a broken counter file is skipped, a valid one is OMP's number", async () => {
	await withCounters(async write => {
		await write("broken.json", "{not json");
		await write("empty.json", "");
		await write("s1.json", counter("s1", 87.3, NOW));
		const rates = await publishedRates();
		assert.equal(rates.size, 1);
		assert.equal(rates.get("s1"), 87.3);
	});
});

test("a meter without a reading leaves the session unmeasured, not at zero", async () => {
	await withCounters(async write => {
		await write("s2.json", counter("s2", null, NOW));
		const rates = await publishedRates();
		assert.equal(rates.has("s2"), true);
		assert.equal(rates.get("s2"), undefined);
	});
});
