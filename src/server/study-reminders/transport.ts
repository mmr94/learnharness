import https from "node:https";
import { lookup as dnsLookup } from "node:dns/promises";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { allowedStudyPushEndpoint, StudyReminderError, type StudyPushSubscription } from "../../core/study-reminders.ts";
import type { ReminderVapidKeys } from "./store.ts";

const private4 = new BlockList();
for (const [address, prefix] of [
	["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
	["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16],
	["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) private4.addSubnet(address, prefix, "ipv4");
const global6 = new BlockList(); global6.addSubnet("2000::", 3, "ipv6");
const private6 = new BlockList();
for (const [address, prefix] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const) private6.addSubnet(address, prefix, "ipv6");
export function isPublicStudyPushAddress(address: string): boolean {
	if (address.includes("%")) return false;
	const family = isIP(address);
	return family === 4 ? !private4.check(address, "ipv4") : family === 6 && global6.check(address, "ipv6") && !private6.check(address, "ipv6");
}

export interface StudyPushMessage {
	kind: "study-reminder" | "study-reminder-test" | "coach-reminder";
	locale: "fr" | "en";
	concept?: string;
}
/** Never send arbitrary Markdown, multiline content, direction controls,
 * addresses or credentials as a lock-screen label. */
export function reminderConcept(value: unknown): string | undefined {
	if (typeof value !== "string" || /[\p{C}\p{Zl}\p{Zp}<>@]|:\/\/|www\.|\b(?:bearer\s+|sk-|gh[pousr]_|github_pat_)/iu.test(value)) return;
	const clean = value.trim().replace(/\s+/gu, " ");
	if (!clean) return;
	const chars = Array.from(clean);
	return chars.length > 64 ? chars.slice(0, 63).join("") + "…" : clean;
}
export interface StudyPushSendInput {
	subscription: StudyPushSubscription;
	keys: ReminderVapidKeys;
	message: StudyPushMessage;
	ttlSeconds: number;
	topic: string;
	signal: AbortSignal;
}
export interface StudyPushSendResult { statusCode: number; retryAfterSeconds?: number }
export type StudyPushSender = (input: StudyPushSendInput) => Promise<StudyPushSendResult>;

/** Build a DNS lookup that rechecks the complete answer and pins the chosen
 * public IP to this socket. No follow-up DNS resolution or HTTP redirects. */
export function createStudyPushLookup(resolve = dnsLookup): LookupFunction {
	return (hostname, options, callback) => {
		const fail = () => {
			const error = new Error("Push service resolution unavailable") as NodeJS.ErrnoException;
			error.code = "EACCES"; callback(error, "", 0);
		};
		if (!allowedStudyPushEndpoint(`https://${hostname}/`)) { fail(); return; }
		void Promise.resolve().then(() => resolve(hostname, { all: true, verbatim: true })).then(addresses => {
			if (!addresses.length || addresses.some(item => !isPublicStudyPushAddress(item.address))) { fail(); return; }
			const candidates = addresses.filter(item => !options.family || item.family === options.family).sort((a, b) => a.family - b.family);
			if (!candidates.length) { fail(); return; }
			if (options.all) callback(null, candidates);
			else callback(null, candidates[0]!.address, candidates[0]!.family);
		}, fail);
	};
}

/** The maintained SDK performs encryption/VAPID only. Its default sender has
 * no response-body bound and only a socket-idle timeout; this adapter owns a
 * bounded HTTPS exchange and never exposes a provider error body/endpoint. */
export function createStudyPushSender(options: {
	request?: typeof https.request;
	lookup?: LookupFunction;
	buildRequest?: typeof import("web-push").generateRequestDetails;
	deadlineMs?: number;
} = {}): StudyPushSender {
	return async input => {
		if (!allowedStudyPushEndpoint(input.subscription.endpoint) || input.signal.aborted) throw new StudyReminderError("transport_unavailable");
		const payload = JSON.stringify({ kind: input.message.kind, locale: input.message.locale,
			concept: input.message.kind === "study-reminder-test" ? undefined : reminderConcept(input.message.concept) });
		if (Buffer.byteLength(payload) > 1024 || !/^[A-Za-z0-9_-]{1,32}$/.test(input.topic) || !["study-reminder", "study-reminder-test", "coach-reminder"].includes(input.message.kind) || !["fr", "en"].includes(input.message.locale)) throw new StudyReminderError("transport_unavailable");
		let details: ReturnType<typeof import("web-push").generateRequestDetails>;
		try {
			const build = options.buildRequest ?? (await import("web-push")).generateRequestDetails;
			details = build(input.subscription, payload, { vapidDetails: input.keys, TTL: Math.min(7200, Math.max(0, Math.floor(input.ttlSeconds))), contentEncoding: "aes128gcm", urgency: "low", topic: input.topic });
		} catch { throw new StudyReminderError("transport_unavailable"); }
		if (details.endpoint !== input.subscription.endpoint || details.method !== "POST" || details.body.byteLength > 4096) throw new StudyReminderError("transport_unavailable");
		const url = new URL(details.endpoint);
		return new Promise<StudyPushSendResult>((resolve, reject) => {
			const controller = new AbortController();
			const agent = new https.Agent({ keepAlive: false, proxyEnv: { NODE_ENV: process.env.NODE_ENV ?? "production" } });
			const finish = (result?: StudyPushSendResult) => {
				if (settled) return;
				settled = true;
				clearTimeout(timer); input.signal.removeEventListener("abort", onAbort); agent.destroy();
				if (result) resolve(result); else reject(new StudyReminderError("transport_unavailable"));
			};
			const onAbort = () => { controller.abort(); finish(); };
			let settled = false;
			const timer = setTimeout(() => { controller.abort(); finish(); }, Math.max(1, options.deadlineMs ?? 15_000));
			input.signal.addEventListener("abort", onAbort, { once: true });
			if (input.signal.aborted) controller.abort();
			try {
				const request = (options.request ?? https.request)({
					protocol: "https:", hostname: url.hostname, port: 443, path: url.pathname + url.search,
					method: "POST", headers: details.headers, agent, lookup: options.lookup ?? createStudyPushLookup(),
					servername: url.hostname, rejectUnauthorized: true, signal: controller.signal,
				}, response => {
					let bytes = 0;
					response.on("data", (chunk: Buffer) => { bytes += chunk.length; if (bytes > 4096) { controller.abort(); finish(); } });
					response.once("aborted", () => finish());
					response.once("error", () => finish());
					response.once("end", () => {
						const statusCode = response.statusCode ?? 0;
						// A redirect is a terminal response; it is never followed.
						const retry = response.headers["retry-after"];
						let parsed: number | undefined;
						if (typeof retry === "string" && retry.length <= 128) {
							const seconds = /^\d+$/.test(retry) ? Number(retry) : Math.ceil((Date.parse(retry) - Date.now()) / 1000);
							if (Number.isFinite(seconds)) parsed = Math.max(0, Math.min(7200, seconds));
						}
						finish(statusCode >= 100 && statusCode <= 599 ? { statusCode, ...(parsed !== undefined ? { retryAfterSeconds: parsed } : {}) } : undefined);
					});
				});
				request.once("socket", socket => socket.once("secureConnect", () => {
					if (!socket.remoteAddress || !isPublicStudyPushAddress(socket.remoteAddress)) { controller.abort(); finish(); }
				}));
				request.once("error", () => finish());
				request.end(details.body);
			} catch { finish(); }
		});
	};
}
