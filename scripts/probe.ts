// Prints the rate of every session whose transcript was written recently, and the
// rates the OMP extension published. Run with `bun scripts/probe.ts` from the
// plugin folder.
import { publishedCounters } from "../src/live";
import { recentlyActive, sessionRate } from "../src/sessions";

const now = Number(process.env.PROBE_NOW ?? Date.now());
const published = await publishedCounters();
const ids = await recentlyActive(now);
console.log(`now=${now} active=${ids.length} published=${published.size}`);
for (const sessionId of ids) {
	const sample = await sessionRate(sessionId, now);
	console.log(JSON.stringify({ sessionId, published: published.get(sessionId), sample }));
}
