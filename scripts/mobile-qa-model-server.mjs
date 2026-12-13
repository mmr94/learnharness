/** Local, deterministic OpenAI-compatible fixture. It never proxies a request. */
import http from "node:http";

export const MOBILE_QA_MODELS = [
	{ id: "qa-strong", input_modalities: ["text", "image"], context_length: 32768, max_output_tokens: 2048 },
	{ id: "qa-cheap", input_modalities: ["text", "image"], context_length: 32768, max_output_tokens: 2048 },
	{ id: "qa-vision", input_modalities: ["text", "image"], context_length: 32768, max_output_tokens: 2048 },
	{ id: "qa-alternative", input_modalities: ["text", "image"], context_length: 32768, max_output_tokens: 2048 },
];

// Playwright and its loopback model server share a worker. Register a response
// only for the current disposable runtime, without exposing a control endpoint.
const submissions = new Map();
/** @param {string} origin
 * @param {(model: string, input: unknown) => Promise<unknown>} respond */
export function mockMobileSubmission(origin, respond) {
	if (!submissions.has(origin)) throw new Error("Missing synthetic model server");
	submissions.set(origin, respond);
}

export async function createMobileModelServer() {
	const requests = [];
	const server = http.createServer(async (request, response) => {
		const pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
		response.setHeader("cache-control", "no-store");
		if (request.method === "GET" && pathname === "/v1/models") {
			response.writeHead(200, { "content-type": "application/json" });
			response.end(JSON.stringify({ object: "list", data: MOBILE_QA_MODELS })); return;
		}
		if (request.method !== "POST" || pathname !== "/v1/chat/completions") {
			response.writeHead(404).end(); return;
		}
		let bytes = 0; const chunks = [];
		try {
			for await (const chunk of request) {
				bytes += chunk.length;
				if (bytes > 4 * 1024 * 1024) { response.writeHead(413).end(); return; }
				chunks.push(chunk);
			}
			const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
			// Keep metadata only, never learner text, images, prompts, or credentials.
			requests.push({ method: request.method, pathname, model: body.model, messageCount: body.messages?.length ?? 0 });
			const tools = body.tools ?? [];
			const maySend = tools.some(tool => tool?.function?.name === "send_to_user");
			const previous = body.messages?.at(-1);
			const content = "Réponse synthétique locale pour vérifier l’interface mobile. Aucune réponse de fournisseur réel n’est utilisée.";
			const respond = submissions.get(origin);
			let toolCall = maySend && previous?.role !== "tool" ? { name: "send_to_user", arguments: JSON.stringify({ message: content }) } : null;
			if (respond && previous?.role === "user" && tools.some(tool => tool?.function?.name === "submit_result")) {
				const text = typeof previous.content === "string" ? previous.content : previous.content.find(part => part.type === "text").text;
				toolCall = { name: "submit_result", arguments: JSON.stringify(await respond(body.model, JSON.parse(text))) };
			}
			const message = toolCall ? { role: "assistant", content: null, tool_calls: [{ id: "qa_mobile_" + requests.length, type: "function", function: toolCall }] } : { role: "assistant", content };
			if (body.stream !== true) {
				response.writeHead(200, { "content-type": "application/json" });
				response.end(JSON.stringify({ id: "qa_completion_" + requests.length, object: "chat.completion", created: Math.floor(Date.now() / 1000), model: body.model, choices: [{ index: 0, message, finish_reason: toolCall ? "tool_calls" : "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })); return;
			}
			response.writeHead(200, { "content-type": "text/event-stream", connection: "close" });
			const chunk = delta => ({ id: "qa_completion_" + requests.length, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: body.model, choices: [{ index: 0, delta, finish_reason: null }] });
			response.write("data: " + JSON.stringify(chunk({ role: "assistant", content: "" })) + "\n\n");
			response.write("data: " + JSON.stringify(chunk(toolCall ? { tool_calls: message.tool_calls.map((tool, index) => ({ ...tool, index })) } : { content })) + "\n\n");
			const end = chunk({}); end.choices[0].finish_reason = toolCall ? "tool_calls" : "stop";
			response.end("data: " + JSON.stringify(end) + "\n\ndata: [DONE]\n\n");
		} catch { if (!response.headersSent) response.writeHead(400); response.end(); }
	});
	await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
	const address = server.address();
	const origin = "http://127.0.0.1:" + address.port;
	submissions.set(origin, null);
	return { origin, requests,
		async close() { submissions.delete(origin); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } };
}
