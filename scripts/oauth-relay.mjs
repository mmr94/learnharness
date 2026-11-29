#!/usr/bin/env node
/** Administrator-only Docker exec helper. stdin/stdout are opaque HTTP bytes.
 * No listener, token storage, gateway route, or provider request is created. */
import net from "node:net";
import { Transform } from "node:stream";
import { pathToFileURL } from "node:url";
import path from "node:path";

export const OAUTH_RELAY_LIMIT = 64 * 1024;
export const OAUTH_RELAY_TIMEOUT = 35_000;

export function validRelayPort(value) {
	const text = String(value);
	if (!/^\d{4,5}$/.test(text) || Number(text) < 1024 || Number(text) > 65535) throw new Error("Invalid OAuth callback port.");
	return Number(text);
}

function limitBytes(limit) {
	let total = 0;
	return new Transform({ transform(chunk, _encoding, callback) {
		total += chunk.length;
		callback(total > limit ? new Error("OAuth relay byte limit exceeded.") : null, chunk);
	} });
}

/** An injectable socket permits byte-exact tests without a real provider. */
export async function relayStreams(value, options = {}) {
	const port = validRelayPort(value);
	const input = options.input ?? process.stdin, output = options.output ?? process.stdout;
	const connect = options.connect ?? net.connect;
	const socket = connect({ host: "127.0.0.1", port, allowHalfOpen: true });
	const request = limitBytes(options.maxBytes ?? OAUTH_RELAY_LIMIT), response = limitBytes(options.maxBytes ?? OAUTH_RELAY_LIMIT);
	await new Promise((resolve, reject) => {
		let finished = false;
		const finish = error => {
			if (finished) return; finished = true;
			clearTimeout(timer); input.unpipe(request); request.unpipe(socket); socket.unpipe(response); response.unpipe(output);
			request.destroy(); response.destroy(); socket.destroy(); input.pause();
			options.signal?.removeEventListener("abort", abort);
			error ? reject(new Error("OAuth relay interrupted.")) : resolve();
		};
		const abort = () => finish(new Error("Aborted."));
		const timer = setTimeout(abort, options.timeoutMs ?? OAUTH_RELAY_TIMEOUT);
		for (const stream of [input, output, socket, request, response]) stream.once("error", finish);
		input.once("close", () => { if (!input.readableEnded) abort(); });
		socket.once("close", () => finish());
		socket.pipe(response).pipe(output, { end: false });
		input.pipe(request).pipe(socket);
		if (options.signal?.aborted) abort(); else options.signal?.addEventListener("abort", abort, { once: true });
	});
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
	const controller = new AbortController();
	const stop = () => controller.abort();
	process.once("SIGINT", stop); process.once("SIGTERM", stop);
	if (process.argv.length !== 3) { process.stderr.write("Invalid OAuth relay invocation.\n"); process.exitCode = 1; }
	else relayStreams(process.argv[2], { signal: controller.signal }).catch(() => {
		process.stderr.write("OAuth callback relay failed.\n"); process.exitCode = 1;
	}).finally(() => {
		process.removeListener("SIGINT", stop); process.removeListener("SIGTERM", stop);
		process.stdin.destroy();
	});
}
