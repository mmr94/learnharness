import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { getCoachPlan, submitCoachAnswer } from "../lib/coach-client.ts";
import { StudyRequestError } from "../lib/study-client.ts";
import { createStudyHttpResponse } from "../src/server/study/http.ts";
import type { StudyRuntime } from "../src/server/study/runtime.ts";
import { StudyDomainError } from "../src/core/study.ts";

const origin = "http://localhost";
const route = "/api/study/coach";
const input = { exerciseId: randomUUID(), answer: "Une différence de potentiel", assisted: true };
const exercise = {
	id: input.exerciseId, cardId: "card-1", notion: "Tension", kind: "open", prompt: "Que mesure un voltmètre ?",
	hint: "Entre deux points", createdAt: 1, solution: "Private solution", explanation: "Private explanation",
};

function fixture() {
	const commands: unknown[] = [];
	const changes: string[] = [];
	const runtime = {
		getCoachPlan: async () => ({ concepts: [], tasks: [exercise], due: 0, newAvailable: 0, minutes: 1, mistakes: 0, nextLesson: null, preparing: false }),
		async submitCoachAnswer(command: typeof input) {
			commands.push(command);
			if (command.exerciseId !== exercise.id) throw new StudyDomainError("not_found", "Private provider information");
			return {
				attempt: { exerciseId: command.exerciseId, cardId: exercise.cardId, assisted: command.assisted, at: 2, result: "correct" },
				feedback: "Exact", solution: exercise.solution, explanation: exercise.explanation,
			};
		},
		changed(_: unknown, area: string) { changes.push(area); },
	} as unknown as StudyRuntime;
	const handle = createStudyHttpResponse({ getRuntime: () => runtime });
	return { commands, changes, handle };
}

test("the browser receives no correction until the server accepts the answer and preserves its aid flag", async t => {
	const { handle, commands, changes } = fixture();
	t.mock.method(globalThis, "fetch", async (path: string, init: RequestInit) => {
		assert.equal(init.credentials, "same-origin");
		const request = new Request(new URL(path, origin), init);
		request.headers.set("origin", origin);
		const response = await handle(request);
		assert.equal(response.headers.get("cache-control"), "no-store");
		return response;
	});
	const plan = await getCoachPlan();
	assert.equal(plan.tasks[0]?.hint, exercise.hint);
	assert.doesNotMatch(JSON.stringify(plan), /Private/);
	assert.deepEqual(changes, []);
	const result = await submitCoachAnswer(input);
	assert.equal(result.solution, exercise.solution);
	assert.equal(result.attempt.assisted, true);
	assert.deepEqual(commands, [input]);
	assert.deepEqual(changes, ["reviews"]);
	await assert.rejects(submitCoachAnswer({ ...input, exerciseId: randomUUID() }), error =>
		error instanceof StudyRequestError && error.status === 404 && !error.message.includes("Private"));
	assert.equal(commands.length, 2);
	assert.deepEqual(changes, ["reviews"]);
});

test("coach answers reject cross-origin requests, invented assessments and invalid values before grading", async () => {
	const { handle, commands, changes } = fixture();
	const send = (payload: unknown, headers: Record<string, string> = {}) => handle(new Request(origin + route + "/answer", {
		method: "POST", body: JSON.stringify(payload),
		headers: { origin, "content-type": "application/json", "x-learnharness-study": "1", ...headers },
	}));
	assert.equal((await send(input, { origin: "https://unrelated.invalid" })).status, 403);
	assert.equal((await send(input, { "x-learnharness-study": "" })).status, 403);
	assert.equal((await send(input, { "content-type": "text/plain" })).status, 415);
	for (const values of [
		{ answer: "  \n" }, { answer: "x".repeat(4001) }, { exerciseId: "bad" }, { assisted: "false" }, { assisted: undefined },
		{ result: "correct" }, { model: "invented" }, { profile: "other" },
	]) assert.equal((await send({ ...input, ...values })).status, 400);
	assert.equal((await handle(new Request(origin + route + "?profile=other"))).status, 400);
	assert.equal((await handle(new Request(origin + route + "/answer"))).status, 405);
	assert.deepEqual(commands, []);
	assert.deepEqual(changes, []);
});
