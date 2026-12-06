/// <reference types="node" />
// One status bar item (live agent count + total output t/s), polled every 2 s,
// and a sidebar panel that shows the rate history and per-session rates. The
// number is OMP's own live meter, published per session by the omp-tps
// extension; a session counts as live while its counter is fresh.
import type { OrcaWorkerApi } from "orca/worker";
import { publishedCounters } from "./live";
import { sessionDir, sessionRole } from "./sessions";
import { decayedLiveRate, historyView, liveView, type Counter, type PanelState, type Tone } from "./tps";

const LIVE = "tps-live";
const PANEL = "agents-live";
const INTERVAL_MS = 2000;
/** Ring buffer of total-rate samples for the panel's wave: 2 s apart, 4 minutes. */
const HISTORY_SAMPLES = 120;
/** A counter this fresh means the session is streaming now; older ones are idle. */
const LIVE_WINDOW_MS = 120_000;
/** A session counts as live only when its decayed rate is above this many t/s.
 *  OMP's keepalives publish a token or two, which would otherwise read as live. */
const LIVE_MIN_RATE = 5;

let timer: NodeJS.Timeout | undefined;

export function deactivate(): void {
	clearInterval(timer);
}

export default function activate(orca: OrcaWorkerApi): void {
	const sent = new Map<string, string>();
	const history: number[] = [];
	let last: PanelState = { count: 0, total: 0, sessions: [], history: [] };
	let busy = false;

	async function publish(id: string, view: { text: string; tone: Tone; tooltip: string }): Promise<void> {
		const key = JSON.stringify(view);
		if (sent.get(id) === key) return;
		sent.set(id, key);
		await orca.host.call("statusBar.update", { id, ...view });
	}

	async function tick(): Promise<void> {
		if (busy) return;
		busy = true;
		try {
			const now = Date.now();
			const counters = await publishedCounters();

			// Only live sessions count: those whose OMP meter published a reading
			// within the window AND whose decayed rate is above the minimum. OMP's
			// keepalives publish a token or two, which would otherwise read as live.
			// This covers in-process subagents too — they have no entry in Orca's
			// session list but do publish a counter.
			const live: { sessionId: string; counter: Counter }[] = [];
			for (const [sessionId, counter] of counters) {
				if (counter === undefined || counter.rate === null || now - counter.ts > LIVE_WINDOW_MS) continue;
				if (decayedLiveRate(counter.rate, now - counter.ts) < LIVE_MIN_RATE) continue;
				live.push({ sessionId, counter });
			}

			// Each live session: its short id, the directory it runs in, and its
			// role (bot, subagent or main). Resolved once per session, cached.
			const dirs = new Map<string, string>();
			const roles = new Map<string, "bot" | "subagent" | "main">();
			await Promise.all(
				live.map(async ({ sessionId }) => {
					dirs.set(sessionId, (await sessionDir(sessionId)) ?? "");
					roles.set(sessionId, (await sessionRole(sessionId)) ?? "main");
				}),
			);

			const sessions = live
				.map(({ sessionId, counter }) => ({
					id: sessionId.slice(0, 8),
					dir: dirs.get(sessionId) ?? "",
					rate: decayedLiveRate(counter.rate ?? 0, now - counter.ts),
					live: true,
					role: roles.get(sessionId) ?? "main",
				}))
				.sort((a, b) => b.rate - a.rate);
			const total = sessions.reduce((sum, session) => sum + session.rate, 0);

			history.push(total);
			if (history.length > HISTORY_SAMPLES) history.splice(0, history.length - HISTORY_SAMPLES);
			last = { count: sessions.length, total, sessions, history: [...history] };

			await publish(LIVE, liveView(sessions.length, total));
		} catch (error) {
			orca.log(`omp-tps: ${(error as Error).message}`);
		} finally {
			busy = false;
		}
	}

	orca.panels.handle("agents.state", () => last);

	void tick();
	timer = setInterval(() => void tick(), INTERVAL_MS);
}
