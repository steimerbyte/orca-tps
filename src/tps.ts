// Rates the way OMP computes them: the live number is OMP's own token-rate meter,
// published per session by the omp-tps extension; the fallback is OMP's
// whole-request average, billed output tokens over the request duration.

/** OMP ignores a request whose measured duration is below this. */
export const MIN_DURATION_MS = 100;

/**
 * Half-life of the live-reading decay: a session whose OMP meter has not moved for
 * this long is considered done generating, and its displayed rate falls toward
 * zero at half this time. OMP's meter holds its value between messages (a tool
 * execution neither ages nor counts as stream time), so without this the number
 * freezes during tool calls; the decay makes the display move while a session is
 * quiet again. A fresh reading always wins, so a resumed stream snaps back to
 * OMP's own number immediately.
 */
export const LIVE_DECAY_HALF_LIFE_MS = 8_000;

/** The rate to display for a live reading published `ageMs` ago. */
export function decayedLiveRate(rate: number, ageMs: number): number {
	if (ageMs <= 0) return rate;
	return rate * 2 ** (-ageMs / LIVE_DECAY_HALF_LIFE_MS);
}

export interface AssistantMessage {
	role?: string;
	timestamp?: number;
	duration?: number;
	model?: string;
	usage?: { output?: number };
}

export interface Sample {
	/** Output tokens per second, as OMP's whole-request average computes it. */
	rate: number;
	/** Output tokens of that request. */
	output: number;
	/** Request duration in seconds, time to first token included. */
	seconds: number;
	model: string;
}

export type Tone = "neutral" | "accent" | "success" | "warning" | "danger";

export interface View {
	text: string;
	tone: Tone;
	tooltip: string;
}

/** The newest assistant message that carries usage, scanning a file tail backwards.
 *  A tail that starts mid-line needs no special case: the cut line does not parse. */
export function newestAssistant(tail: string): AssistantMessage | undefined {
	const lines = tail.split("\n");
	for (let index = lines.length - 1; index >= 0; index--) {
		const line = lines[index]!;
		if (!line.includes('"role":"assistant"')) continue;
		let entry: { type?: string; message?: AssistantMessage };
		try {
			entry = JSON.parse(line) as { type?: string; message?: AssistantMessage };
		} catch {
			continue; // a half-written or corrupt line is left to the next tick
		}
		const message = entry.message;
		if (entry.type === "message" && message?.role === "assistant" && typeof message.usage?.output === "number") {
			return message;
		}
	}
	return undefined;
}

/** OMP's whole-request average: billed output over the full duration, TTFT included. */
export function wholeRate(message: AssistantMessage): Sample | undefined {
	const output = message.usage?.output;
	const duration = message.duration;
	if (typeof output !== "number" || !Number.isFinite(output) || output <= 0) return undefined;
	if (typeof duration !== "number" || !Number.isFinite(duration) || duration < MIN_DURATION_MS) return undefined;
	const rate = (output * 1000) / duration;
	if (!Number.isFinite(rate) || rate <= 0) return undefined;
	return { rate, output, seconds: duration / 1000, model: message.model ?? "?" };
}

export interface Counter {
	sessionId: string;
	/** OMP's meter reading, or null while it has no reading yet. */
	rate: number | null;
	ts: number;
}

/** A counter file's content, or undefined when it is not a usable counter. */
export function parseCounter(text: string): Counter | undefined {
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		return undefined;
	}
	if (value === null || typeof value !== "object") return undefined;
	const { sessionId, rate, ts } = value as Record<string, unknown>;
	if (typeof sessionId !== "string" || typeof ts !== "number") return undefined;
	if (rate !== null && typeof rate !== "number") return undefined;
	return { sessionId, rate, ts };
}

/** The one status bar item: the live agent count and the total output t/s. */
export function liveView(count: number, total: number): View {
	const noun = count === 1 ? "Session" : "Sessions";
	const tooltip = `${count} laufende ${noun} · ${Math.round(total)} t/s Summe`.slice(0, 256);
	return {
		text: count > 0 ? `${count} · ${Math.round(total)} t/s` : "–",
		tone: count > 0 ? "success" : "neutral",
		tooltip,
	};
}

/** What the panel shows: the count, the total, the sessions and the rate history. */
export interface PanelState {
	count: number;
	total: number;
	sessions: { id: string; dir: string; rate: number; live: boolean; role: "bot" | "subagent" | "main" }[];
	history: number[];
}

/** The panel's headline: `6 Agents · 1685 t/s`. */
export function historyView(state: PanelState): { text: string; tone: Tone } {
	return {
		text: state.count > 0 ? `${state.count} Agents · ${Math.round(state.total)} t/s` : "keine Agents live",
		tone: state.count > 0 ? "success" : "neutral",
	};
}
