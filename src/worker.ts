/// <reference types="node" />
// One status bar item (live agent count + total output t/s), polled every 2 s,
// and a sidebar panel that shows the rate history and per-session rates. The
// numbers are OMP's own: its live meter when the extension published one, else
// OMP's whole-request average from the transcript.
import type { OrcaWorkerApi } from "orca/worker";
import { publishedRates } from "./live";
import { recentlyActive, sessionRate } from "./sessions";
import { historyView, liveView, type PanelState, type Sample, type Tone } from "./tps";

const LIVE = "tps-live";
const PANEL = "agents-live";
const INTERVAL_MS = 2000;
const SESSION_LIMIT = 50;
/** Ring buffer of total-rate samples for the panel's wave: 2 s apart, 4 minutes. */
const HISTORY_SAMPLES = 120;

let timer: NodeJS.Timeout | undefined;

export function deactivate(): void {
	clearInterval(timer);
}

interface Reading {
	rate: number;
	/** Where the number came from: OMP's live meter, or its last-request average. */
	live: boolean;
	sample?: Sample;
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

	async function focusedSession(): Promise<{ sessionId: string; title: string } | undefined> {
		if (!orca.host.has("agents.list")) return undefined;
		try {
			const { agents } = await orca.host.call("agents.list", {});
			const known = agents.filter(agent => agent.sessionId);
			// A workspace can hold several agents; the one at work is the interesting one.
			const pick = known.find(agent => agent.state === "working") ?? known[0];
			if (!pick?.sessionId) return undefined;
			return { sessionId: pick.sessionId, title: pick.title ?? pick.sessionId.slice(0, 8) };
		} catch (error) {
			orca.log(`omp-tps: agents.list: ${(error as Error).message}`);
			return undefined;
		}
	}

	async function runningSessions(now: number): Promise<{ sessionId: string; title: string }[]> {
		try {
			if (orca.host.has("agent.listSessions")) {
				const { sessions } = await orca.host.call("agent.listSessions", { limit: SESSION_LIMIT });
				return sessions
					.filter(session => session.running)
					.map(session => ({ sessionId: session.sessionId, title: session.title || session.sessionId.slice(0, 8) }));
			}
		} catch (error) {
			orca.log(`omp-tps: agent.listSessions: ${(error as Error).message}`);
		}
		// Orca cannot say which sessions run: fall back to transcripts written just now.
		return (await recentlyActive(now)).map(sessionId => ({ sessionId, title: sessionId.slice(0, 8) }));
	}

	async function tick(): Promise<void> {
		if (busy) return;
		busy = true;
		try {
			const now = Date.now();
			const running = await runningSessions(now);
			const published = await publishedRates();

			// Only sessions without an OMP reading need their transcript read.
			const fallback = new Map<string, Sample | undefined>();
			await Promise.all(
				running
					.filter(session => published.get(session.sessionId) === undefined)
					.map(async session => fallback.set(session.sessionId, await sessionRate(session.sessionId, now))),
			);
			const read = (sessionId: string): Reading | undefined => {
				const live = published.get(sessionId);
				if (live !== undefined) return { rate: live, live: true };
				const sample = fallback.get(sessionId);
				return sample ? { rate: sample.rate, live: false, sample } : undefined;
			};

			const sessions = running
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
