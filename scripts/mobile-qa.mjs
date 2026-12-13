#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { createMobileQaRuntime, prepareMobileQaPayload } from "./mobile-qa-runtime.mjs";

const root = path.resolve(import.meta.dirname, "..");
const args = process.argv.slice(2);
const mode = args.shift() ?? "test";
if (!["serve", "test"].includes(mode)) throw new Error("Usage: node scripts/mobile-qa.mjs [serve|test] [Playwright options]");
const prepared = prepareMobileQaPayload(process.env.LH_MOBILE_QA_STANDALONE);
let runtime, child, requestedSignal;
const stop = signal => { requestedSignal = signal; if (child && child.exitCode === null && child.signalCode === null) child.kill(signal); };
const onInterrupt = () => stop("SIGINT");
const onTerminate = () => stop("SIGTERM");
process.once("SIGINT", onInterrupt); process.once("SIGTERM", onTerminate);
try {
	if (mode === "serve") {
		const port = process.env.LH_MOBILE_QA_PORT === undefined ? undefined : Number(process.env.LH_MOBILE_QA_PORT);
		if (port !== undefined && (!Number.isInteger(port) || port < 1024 || port > 65535)) throw new Error("LH_MOBILE_QA_PORT must be an integer between 1024 and 65535.");
		runtime = await createMobileQaRuntime({ ...prepared, port, coachDemo: process.env.LH_COACH_DEMO === "1" });
		const manifestFile = path.join(prepared.taskRoot, "manual-manifest.json");
		fs.writeFileSync(manifestFile, JSON.stringify({ origin: runtime.origin, manifest: runtime.manifest, artifactsDirectory: runtime.artifactsDirectory }, null, 2), { mode: 0o600 });
		console.log(JSON.stringify({ mode, origin: runtime.origin, manifestFile, artifactsDirectory: runtime.artifactsDirectory }));
		if (!requestedSignal) await new Promise(resolve => { process.once("SIGINT", resolve); process.once("SIGTERM", resolve); });
	} else {
		const evidence = path.join(prepared.taskRoot, "evidence"); fs.mkdirSync(evidence, { mode: 0o700 });
		console.log("Mobile QA evidence: " + evidence);
		child = spawn(process.execPath, ["--import", "tsx", path.join(root, "node_modules/playwright/cli.js"), "test", ...args], { cwd: root, env: { ...process.env, LH_MOBILE_QA_PAYLOAD: prepared.payload, LH_MOBILE_QA_TASK_ROOT: prepared.taskRoot, LH_MOBILE_QA_ARTIFACTS: evidence }, stdio: "inherit" });
		const result = await new Promise((resolve, reject) => { child.once("error", reject); child.once("exit", (code, signal) => resolve({ code, signal })); });
		process.exitCode = requestedSignal === "SIGINT" ? 130 : requestedSignal === "SIGTERM" ? 143 : result.code ?? 1;
	}
} finally {
	process.removeListener("SIGINT", onInterrupt); process.removeListener("SIGTERM", onTerminate);
	await runtime?.close();
	// Evidence and fixture state remain private for diagnosis; remove only the
	// large copied payload after every consumer has stopped.
	fs.rmSync(prepared.payload, { recursive: true, force: true });
}
