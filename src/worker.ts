/// <reference types="node" />
// One status bar item (live agent count + total output t/s), polled every 2 s,
// and a sidebar panel that shows the rate history and per-session rates. The
// number is OMP's own live meter, published per session by the omp-tps
// extension; a session counts as live while its counter is fresh.
import type { OrcaWorkerApi } from "orca/worker";
import { publishedCounters } from "./live";
import { decayedLiveRate, historyView, liveView, type PanelState, type Tone } from "./tps";

const LIVE = "tps-live";
const PANEL = "agents-live";
const INTERVAL_MS = 2000;
/** Ring buffer of total-rate samples for the panel's wave: 2 s apart, 4 minutes. */
const HISTORY_SAMPLES = 120;
/** A counter this fresh means the session is streaming now; older ones are idle. */
const LIVE_WINDOW_MS = 120_000;

let timer: NodeJS.Timeout | undefined;

export function deactivate(): void {
	clearInterval(timer);
}

interface Reading {
	rate: number;
	/** Where the number came from: OMP's live meter. */
	live: boolean;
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
			// within the window. This covers in-process subagents too — they have no
			// entry in Orca's session list but do publish a counter. A counter that
			// has gone stale (the session finished or went idle) drops out.
			const list: { sessionId: string; title: string }[] = [];
			for (const [sessionId, counter] of counters) {
				if (counter === undefined || counter.rate === null || now - counter.ts > LIVE_WINDOW_MS) continue;
				list.push({ sessionId, title: sessionId.slice(0, 8) });
			}

			const read = (sessionId: string): Reading | undefined => {
				const counter = counters.get(sessionId);
				if (counter === undefined || counter.rate === null) return undefined;
				// OMP's meter holds its value between messages; age it so a tool
				// call does not freeze the display. A fresh reading snaps back.
				return { rate: decayedLiveRate(counter.rate, now - counter.ts), live: true };
			};

			const sessions = list
				.map(session => ({ title: session.title, reading: read(session.sessionId) }))
				.filter(session => session.reading !== undefined)
				.map(session => ({ title: session.title, rate: session.reading!.rate, live: session.reading!.live }))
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
