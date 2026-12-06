import { decayedLiveRate, LIVE_DECAY_HALF_LIFE_MS, historyView, liveView, newestAssistant, parseCounter, wholeRate, type AssistantMessage, type PanelState } from "./tps";
import { assert, test } from "orca/testing";

const message = (extra: Partial<AssistantMessage> = {}): AssistantMessage => ({
	role: "assistant",
	timestamp: 1_796_417_000_000,
	duration: 12_000,
	model: "test-model",
	usage: { output: 870 },
	...extra,
});

const line = (entry: unknown): string => JSON.stringify(entry);
const assistantLine = (extra: Partial<AssistantMessage> = {}): string =>
	line({ type: "message", message: message(extra) });

test("OMP's whole-request average is billed output over the full duration, TTFT included", () => {
	const sample = wholeRate(message());
	assert.equal(sample?.rate, 72.5);
	assert.equal(sample?.output, 870);
	assert.equal(sample?.seconds, 12);
	assert.equal(sample?.model, "test-model");
});

test("a request without a usable duration yields nothing, as OMP ignores it below 100 ms", () => {
	assert.equal(wholeRate(message({ duration: undefined })), undefined);
	assert.equal(wholeRate(message({ duration: 99 })), undefined);
	assert.equal(wholeRate(message({ usage: { output: 0 } })), undefined);
	assert.equal(wholeRate(message({ usage: undefined })), undefined);
});

test("the newest assistant message with usage wins", () => {
	const tail = [
		assistantLine({ usage: { output: 100 } }),
		line({ type: "message", message: { role: "user", content: "next" } }),
		assistantLine({ usage: { output: 870 } }),
	].join("\n");
	assert.equal(newestAssistant(tail)?.usage?.output, 870);
});

test("a transcript without usage, and one whose tail holds no request, yield nothing", () => {
	assert.equal(newestAssistant(line({ type: "message", message: { role: "assistant" } })), undefined);
	assert.equal(newestAssistant(line({ type: "custom", customType: "tool_execution_start" })), undefined);
	assert.equal(newestAssistant(""), undefined);
});

test("a corrupt line is skipped, the last intact request still counts", () => {
	const tail = [assistantLine({ usage: { output: 870 } }), '{"type":"message","message":{"role":"assistant"'].join("\n");
	assert.equal(newestAssistant(tail)?.usage?.output, 870);
});

test("a tail that starts mid-line skips the cut line", () => {
	const tail = ['sage","role":"assistant","usage":{"output":1}}', assistantLine()].join("\n");
	assert.equal(newestAssistant(tail)?.usage?.output, 870);
});

test("the one item shows the count and the total, and a dash when none run", () => {
	assert.equal(liveView(6, 1685.4).text, "6 · 1685 t/s");
	assert.equal(liveView(6, 1685.4).tone, "success");
	assert.equal(liveView(0, 0).text, "–");
	assert.equal(liveView(0, 0).tone, "neutral");
	assert.equal(liveView(1, 100).tooltip, "1 laufende Session · 100 t/s Summe");
	assert.equal(liveView(3, 500).tooltip, "3 laufende Sessions · 500 t/s Summe");
});

test("the panel headline counts agents and total rate", () => {
	const state: PanelState = { count: 6, total: 1685.4, sessions: [], history: [] };
	assert.equal(historyView(state).text, "6 Agents · 1685 t/s");
	assert.equal(historyView(state).tone, "success");
	const empty: PanelState = { count: 0, total: 0, sessions: [], history: [] };
	assert.equal(historyView(empty).text, "keine Agents live");
	assert.equal(historyView(empty).tone, "neutral");
});

test("a published rate is OMP's own number, a null reading is no reading", () => {
	assert.deepEqual(parseCounter('{"sessionId":"s1","rate":87.3,"ts":1796417000000}'), {
		sessionId: "s1",
		rate: 87.3,
		ts: 1796417000000,
	});
	assert.equal(parseCounter('{"sessionId":"s1","rate":null,"ts":1796417000000}')?.rate, null);
	assert.equal(parseCounter("{not json"), undefined);
	assert.equal(parseCounter(""), undefined);
	assert.equal(parseCounter("null"), undefined);
	assert.equal(parseCounter('{"sessionId":"s1","rate":"87","ts":1}'), undefined);
	assert.equal(parseCounter('{"chars":42,"ts":1}'), undefined);
});


test("the live item still shows singular and plural session names in its tooltip", () => {
	assert.equal(liveView(1, 50).tooltip, "1 laufende Session · 50 t/s Summe");
	assert.equal(liveView(2, 50).tooltip, "2 laufende Sessions · 50 t/s Summe");
});

test("a live reading decays toward zero while the meter holds between messages", () => {
	assert.equal(decayedLiveRate(100, 0), 100);
	assert.equal(decayedLiveRate(100, LIVE_DECAY_HALF_LIFE_MS), 50);
	assert.equal(decayedLiveRate(100, 2 * LIVE_DECAY_HALF_LIFE_MS), 25);
	assert.ok(decayedLiveRate(100, 60_000) < 1);
});
