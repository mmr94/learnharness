/** Build only a verified Git export; maintain only its own evidenced images.
 * No source checkout, activation, profile operation or global Docker cleanup.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = "/var/www/learnharness";
const SELF = fileURLToPath(import.meta.url);
const FULL_ID = /^sha256:[a-f0-9]{64}$/;
const CONTAINER_ID = /^[a-f0-9]{64}$/;
const COMMIT = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const RELEASE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
const MAX_ARCHIVE = 4 * 1024 * 1024 * 1024;
const MAX_REPORT = 32 * 1024 * 1024;
const HELP = "Usage: node deploy/build-release.mjs --from-export --kind app|gateway --release NAME --source-archive /absolute/export.tar --source-report /absolute/export.json [--protect sha256:<64 hex> ...] [--exclusive-maintenance]";

export class BuildError extends Error {
	constructor(code) { super(code); this.name = "BuildError"; this.code = code; }
}
function requireCondition(value, code) { if (!value) throw new BuildError(code); }
function unique(values) { return [...new Set(values)].sort(); }
function fingerprint(info) { return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].map(String).join(":"); }
function digestDescriptor(fd) {
	const hash = createHash("sha256"), block = Buffer.alloc(1024 * 1024);
	for (let position = 0;;) {
		const count = fs.readSync(fd, block, 0, block.length, position);
		if (!count) break;
		hash.update(block.subarray(0, count)); position += count;
	}
	return hash.digest("hex");
}
function digestFile(file) {
	const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
	try { return digestDescriptor(fd); } finally { fs.closeSync(fd); }
}
function regularDescriptor(file, maximum) {
	requireCondition(path.isAbsolute(file) && path.resolve(file) === file && fs.realpathSync(file) === file, "SOURCE_PATH_NOT_CANONICAL");
	const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
	try {
		const info = fs.fstatSync(fd, { bigint: true });
		requireCondition(info.isFile() && info.size > 0n && info.size <= BigInt(maximum), "INVALID_SOURCE_FILE");
		return { fd, info };
	} catch (error) { fs.closeSync(fd); throw error; }
}
function privateDirectory(directory) {
	if (!fs.existsSync(directory)) fs.mkdirSync(directory, { mode: 0o700 });
	const info = fs.lstatSync(directory);
	requireCondition(info.isDirectory() && !info.isSymbolicLink() && (info.mode & 0o077) === 0, "EVIDENCE_DIRECTORY_NOT_PRIVATE");
}
function writeJson(file, value) {
	const temporary = file + "." + randomUUID() + ".part";
	const fd = fs.openSync(temporary, "wx", 0o600);
	try { fs.writeFileSync(fd, JSON.stringify(value) + "\n"); fs.fsyncSync(fd); }
	finally { fs.closeSync(fd); }
	fs.renameSync(temporary, file);
}
function syncProgress(fd, event) {
	const bytes = Buffer.from(JSON.stringify(event) + "\n");
	for (let offset = 0; offset < bytes.length;) {
		const count = fs.writeSync(fd, bytes, offset, bytes.length - offset);
		requireCondition(count > 0, "PROGRESS_RECEIPT_WRITE_FAILED"); offset += count;
	}
	fs.fsyncSync(fd);
}

export function parseArguments(args) {
	const result = { fromExport: false, exclusiveMaintenance: false, protect: [] };
	const keys = { "--kind": "kind", "--release": "release", "--source-archive": "archive", "--source-report": "report" };
	for (let index = 0; index < args.length; index++) {
		const argument = args[index];
		if (argument === "--from-export" || argument === "--exclusive-maintenance") {
			const key = argument === "--from-export" ? "fromExport" : "exclusiveMaintenance";
			requireCondition(!result[key], "DUPLICATE_OPTION"); result[key] = true; continue;
		}
		if (argument === "--protect") {
			requireCondition(FULL_ID.test(args[index + 1] ?? ""), "FULL_PROTECTED_IMAGE_ID_REQUIRED");
			result.protect.push(args[++index]); continue;
		}
		const key = keys[argument];
		requireCondition(key && !Object.hasOwn(result, key) && typeof args[index + 1] === "string" && !args[index + 1].startsWith("--"), "INVALID_BUILD_OPTIONS");
		result[key] = args[++index];
	}
	requireCondition(result.fromExport && ["app", "gateway"].includes(result.kind) && RELEASE.test(result.release ?? "") && typeof result.archive === "string" && typeof result.report === "string", "VERIFIED_EXPORT_REQUIRED");
	requireCondition(result.protect.length <= 256 && unique(result.protect).length === result.protect.length, "INVALID_PROTECTED_IMAGE_SELECTION");
	return result;
}

// Reading a tar and projecting a second tar never extracts paths to the host.
const ARCHIVE_INSPECTION = String.raw`
import hashlib,json,os,tarfile
from pathlib import PurePosixPath
critical={"deploy/build-release.mjs","scripts/cleanup-build-images.mjs","Dockerfile","gateway/Dockerfile"}
icons={"public/icons/icon-192.png","public/icons/icon-512.png","public/icons/apple-touch-icon.png"}
kind=os.environ["LH_BUILD_KIND"]
seen=set(); hashes={}; count=0; selected=0
incoming=tarfile.open(fileobj=os.fdopen(3,"rb",closefd=False),mode="r:")
outgoing=tarfile.open(fileobj=os.fdopen(4,"wb",closefd=False),mode="w:") if kind=="gateway" else None
try:
 for member in incoming:
  count+=1
  if count>100000: raise ValueError("archive entries")
  name=member.name.rstrip("/")
  parts=name.split("/")
  if not name or name.startswith("/") or "\\" in name or any(p in ("",".","..") for p in parts): raise ValueError("archive path")
  if name in seen: raise ValueError("duplicate archive entry")
  seen.add(name)
  include=name.startswith("gateway/") or name in icons or name in {"LICENSE","app/manifest.ts","public/learning-sw.js"}
  needed=name in critical or outgoing is not None and include and not member.isdir()
  if needed:
   if not member.isfile() or member.size>2*1024*1024: raise ValueError("source member type or bound")
   data=incoming.extractfile(member).read()
   if len(data)!=member.size: raise ValueError("truncated source member")
   if name in critical: hashes[name]=hashlib.sha256(data).hexdigest()
   if outgoing is not None and include:
    import io
    header=tarfile.TarInfo(name);header.size=len(data);header.mode=member.mode&0o777;header.mtime=member.mtime
    outgoing.addfile(header,io.BytesIO(data));selected+=1
    if name=="gateway/Dockerfile":
     header=tarfile.TarInfo("Dockerfile");header.size=len(data);header.mode=0o644;header.mtime=member.mtime
     outgoing.addfile(header,io.BytesIO(data))
 if outgoing is not None:
  required={"gateway/Dockerfile","LICENSE","app/manifest.ts",*icons}
  if not required.issubset(seen): raise ValueError("gateway source incomplete")
 print(json.dumps({"hashes":hashes,"entries":count,"gatewayMembers":selected},separators=(",",":")))
finally:
 if outgoing is not None: outgoing.close()
 incoming.close()
`;

function inspectArchive(archive, kind, contextFile) {
	const contextFd = kind === "gateway" ? fs.openSync(contextFile, "wx", 0o600) : null;
	try {
		const result = spawnSync("python3", ["-I", "-c", ARCHIVE_INSPECTION], {
			env: { ...process.env, LH_BUILD_KIND: kind },
			stdio: ["ignore", "pipe", "pipe", archive.fd, contextFd ?? "ignore"], timeout: 120_000, maxBuffer: 1024 * 1024,
		});
		requireCondition(!result.error && result.status === 0, "SOURCE_ARCHIVE_INSPECTION_FAILED");
		if (contextFd !== null) fs.fsyncSync(contextFd);
		return JSON.parse(result.stdout.toString());
	} finally { if (contextFd !== null) fs.closeSync(contextFd); }
}

function dockerRun(args) {
	const result = spawnSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 30_000, maxBuffer: 32 * 1024 * 1024 });
	requireCondition(!result.error && result.status === 0, "DOCKER_COMMAND_FAILED"); return result.stdout;
}
function daemonId(run) {
	let id;
	try { id = JSON.parse(run(["info", "--format", "{{json .ID}}"])); } catch { throw new BuildError("DAEMON_ID_UNAVAILABLE"); }
	requireCondition(typeof id === "string" && id.length > 0 && id.length <= 256 && !/[\s\0]/.test(id), "INVALID_DAEMON_ID"); return id;
}
function bareInventory(run) {
	const list = (args, pattern) => {
		const output = run(args).trim(), values = output ? output.split(/\r?\n/) : [];
		requireCondition(values.length <= 10000 && values.every(id => pattern.test(id)), "INVALID_IMAGE_INVENTORY"); return unique(values);
	};
	return { images: list(["image", "ls", "--all", "--quiet", "--no-trunc"], FULL_ID), containers: list(["container", "ls", "--all", "--quiet", "--no-trunc"], CONTAINER_ID), graph: null };
}
function serialSnapshot(snapshot) { return { images: [...snapshot.images.values()], containers: snapshot.containers }; }
function snapshotIds(snapshot) { return snapshot.images instanceof Map ? [...snapshot.images.keys()] : snapshot.images; }

export function selectInvocationCandidates(before, after, evidence) {
	const previous = new Set(snapshotIds(before)), selected = [];
	for (const log of evidence) for (const record of log.records) {
		const matches = [...after.images.keys()].filter(id => id.slice(7).startsWith(record.prefix));
		requireCondition(matches.length === 1, "INVOCATION_IMAGE_ID_NOT_UNAMBIGUOUS");
		if (!previous.has(matches[0])) selected.push(matches[0]);
	}
	return unique(selected);
}

export function spawnBuild(args, { inputFd, logFd }) {
	return new Promise(resolve => {
		const child = spawn("docker", args, { env: { ...process.env, DOCKER_BUILDKIT: "0" }, stdio: [inputFd, logFd, logFd] });
		const handlers = new Map(); let cancelSignal = null, finished = false;
		for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
			const handler = () => { cancelSignal ??= signal; child.kill(signal); }; handlers.set(signal, handler); process.on(signal, handler);
		}
		const finish = value => {
			if (finished) return;
			finished = true;
			for (const [signal, handler] of handlers) process.removeListener(signal, handler);
			resolve({ ...value, cancelRequested: cancelSignal !== null, cancelSignal });
		};
		child.once("error", () => finish({ status: null, signal: null, error: "BUILD_COMMAND_FAILED" }));
		child.once("exit", (status, signal) => finish({ status, signal }));
	});
}

export async function runBuild(options, { root = ROOT, run = dockerRun, build = spawnBuild, toolDirectory = path.resolve(path.dirname(SELF), ".."), emit = value => console.log(JSON.stringify(value)), persistProgress = syncProgress } = {}) {
	const config = parseArguments(["--from-export", "--kind", options.kind, "--release", options.release, "--source-archive", options.archive, "--source-report", options.report, ...(options.exclusiveMaintenance ? ["--exclusive-maintenance"] : []), ...(options.protect ?? []).flatMap(id => ["--protect", id])]);
	requireCondition(path.isAbsolute(root) && fs.realpathSync(root) === root, "DEPLOYMENT_ROOT_NOT_CANONICAL");
	const bootstrap = path.join(root, "bootstrap");
	requireCondition(fs.lstatSync(bootstrap).isDirectory() && !fs.lstatSync(bootstrap).isSymbolicLink(), "BUILD_BOOTSTRAP_UNAVAILABLE");
	const evidenceRoot = path.join(bootstrap, "build-evidence"); privateDirectory(evidenceRoot);
	const directory = path.join(evidenceRoot, `${config.release}-${config.kind}-${randomUUID()}`); privateDirectory(directory);
	const receiptFile = path.join(directory, "receipt.json"), logFile = path.join(directory, "build.log"), iidFile = path.join(directory, "final.iid");
	const progressFile = path.join(directory, "cleanup-progress.jsonl"), contextFile = path.join(directory, "gateway-context.tar");
	const receipt = { version: 1, release: config.release, kind: config.kind, appCommit: null, toolCommit: null, source: null, tools: null, daemon: null, build: { status: "not-run", exitCode: null, signal: null, cancelRequested: false, cancelSignal: null, logFile, iidFile, finalImageId: null }, maintenance: { status: "not-run", applyRequested: config.exclusiveMaintenance }, receiptFile, reclaimBytes: null };
	let source, reportFd, inputFd, logFd, progressFd, before, api, cleanupEligible = false;
	try {
		source = regularDescriptor(config.archive, MAX_ARCHIVE);
		const report = regularDescriptor(config.report, MAX_REPORT); reportFd = report.fd;
		const reportBytes = fs.readFileSync(reportFd);
		requireCondition(fingerprint(fs.fstatSync(reportFd, { bigint: true })) === fingerprint(report.info), "EXPORT_REPORT_CHANGED");
		const document = JSON.parse(reportBytes.toString("utf8"));
		requireCondition(document.version === 1 && document.dryRun === false && COMMIT.test(document.commit ?? "") && /^[a-f0-9]{64}$/.test(document.archiveSha256 ?? "") && Number.isSafeInteger(document.archiveBytes) && BigInt(document.archiveBytes) === source.info.size, "INVALID_EXPORT_REPORT");
		requireCondition(digestDescriptor(source.fd) === document.archiveSha256 && fingerprint(fs.fstatSync(source.fd, { bigint: true })) === fingerprint(source.info), "EXPORT_ARCHIVE_HASH_MISMATCH");
		receipt.appCommit = document.commit;
		receipt.source = { archiveSha256: document.archiveSha256, archiveBytes: document.archiveBytes, reportSha256: createHash("sha256").update(reportBytes).digest("hex") };
		const inspected = inspectArchive(source, config.kind, contextFile);
		requireCondition(fingerprint(fs.fstatSync(source.fd, { bigint: true })) === fingerprint(source.info), "EXPORT_ARCHIVE_CHANGED");
		const helper = path.join(toolDirectory, "scripts/cleanup-build-images.mjs");
		const wrapperHash = digestFile(SELF), helperHash = fs.existsSync(helper) ? digestFile(helper) : null;
		receipt.tools = { wrapperSha256: wrapperHash, helperSha256: helperHash };
		const attestedTools = !!helperHash && inspected.hashes["deploy/build-release.mjs"] === wrapperHash && inspected.hashes["scripts/cleanup-build-images.mjs"] === helperHash;
		if (attestedTools) receipt.toolCommit = document.commit;
		if (helperHash) {
			try {
				const imported = await import(pathToFileURL(helper).href);
				if (["readSnapshot", "readEvidence", "proposeCleanupCandidates", "cleanupBuildImages"].every(key => typeof imported[key] === "function")) api = imported;
			} catch { /* A simple rebuild remains available without a compatible cleanup helper. */ }
		}
		cleanupEligible = !!api && attestedTools;
		requireCondition(!config.exclusiveMaintenance || attestedTools, "EXCLUSIVE_MAINTENANCE_REQUIRES_ATTESTED_TOOLS");
		requireCondition(!config.exclusiveMaintenance || !!api, "INCOMPATIBLE_CLEANUP_TOOL");
		receipt.daemon = daemonId(run);
		before = cleanupEligible ? api.readSnapshot(run) : bareInventory(run);
		writeJson(path.join(directory, "before.json"), cleanupEligible ? serialSnapshot(before) : before);
		receipt.build.status = "running"; writeJson(receiptFile, receipt); emit({ phase: "building", kind: config.kind, receiptFile });
		const context = config.kind === "gateway" ? contextFile : config.archive;
		inputFd = fs.openSync(context, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
		if (config.kind === "app") requireCondition(fingerprint(fs.fstatSync(inputFd, { bigint: true })) === fingerprint(source.info), "EXPORT_ARCHIVE_REPLACED");
		logFd = fs.openSync(logFile, "wx", 0o600);
		const args = ["build", "--force-rm", "--label", `org.opencontainers.image.revision=${document.commit}`, `--memory=${config.kind === "app" ? "6g" : "1g"}`, `--memory-swap=${config.kind === "app" ? "6g" : "1g"}`, "--cpu-period=100000", `--cpu-quota=${config.kind === "app" ? "200000" : "100000"}`, "--iidfile", iidFile, "-t", `${config.kind === "app" ? "learnharness-personal" : "learnharness-gateway"}:${config.release}`, "-f", "Dockerfile", "-"];
		const outcome = await build(args, { inputFd, logFd });
		fs.fsyncSync(logFd); fs.closeSync(logFd); logFd = undefined;
		receipt.build = { ...receipt.build, status: outcome.cancelRequested ? "cancelled" : outcome.status === 0 ? "succeeded" : "failed", exitCode: outcome.status, signal: outcome.signal, cancelRequested: !!outcome.cancelRequested, cancelSignal: outcome.cancelSignal ?? null, error: outcome.error ?? null, logSha256: digestFile(logFile) };
		requireCondition(!outcome.cancelRequested, "BUILD_CANCELLED_MAINTENANCE_FORBIDDEN");
		if (outcome.signal || outcome.error || outcome.status === null) throw new BuildError("BUILD_TERMINATION_NOT_CONFIRMED");
		requireCondition(daemonId(run) === receipt.daemon, "DOCKER_DAEMON_CHANGED");
		requireCondition(fingerprint(fs.fstatSync(source.fd, { bigint: true })) === fingerprint(source.info), "EXPORT_ARCHIVE_CHANGED");
		const after = cleanupEligible ? api.readSnapshot(run) : bareInventory(run);
		writeJson(path.join(directory, "after.json"), cleanupEligible ? serialSnapshot(after) : after);
		if (outcome.status === 0) {
			const fd = regularDescriptor(iidFile, 128);
			try { receipt.build.finalImageId = fs.readFileSync(fd.fd, "utf8").trim(); } finally { fs.closeSync(fd.fd); }
			requireCondition(FULL_ID.test(receipt.build.finalImageId ?? "") && snapshotIds(after).includes(receipt.build.finalImageId), "FINAL_IMAGE_ID_NOT_PROVEN");
		}
		if (!cleanupEligible) {
			receipt.maintenance = { ...receipt.maintenance, status: attestedTools ? "disabled-incompatible-tools" : "disabled-unattested-tools", reason: attestedTools ? "The attested cleanup API is not compatible." : "The source export does not attest this cleanup tool version." };
		} else {
			const evidence = api.readEvidence([logFile]);
			const candidates = selectInvocationCandidates(before, after, evidence);
			const protectedIds = unique([...config.protect, ...before.containers.map(item => item.image), ...after.containers.map(item => item.image), ...(receipt.build.finalImageId ? [receipt.build.finalImageId] : [])]);
			// At least one protected root is required; FROM/tagged roots are never candidates.
			if (!protectedIds.length) {
				for (const image of before.images.values()) if (image.tags.length || image.digests.length) protectedIds.push(image.id);
			}
			const proposal = api.proposeCleanupCandidates(after, { candidates, protectedIds: unique(protectedIds) }, evidence);
			writeJson(path.join(directory, "proposal.json"), { ...proposal, candidates, protectedIds: unique(protectedIds) });
			receipt.maintenance = { ...receipt.maintenance, status: config.exclusiveMaintenance ? "applying" : "proposed", proposed: proposal.planned.map(item => item.id), retained: proposal.retained };
			writeJson(receiptFile, receipt);
			if (proposal.planned.length) {
				progressFd = fs.openSync(progressFile, "wx", 0o600);
				const result = api.cleanupBuildImages({ logs: [logFile], candidates: proposal.planned.map(item => item.id), protectedIds: unique(protectedIds), apply: config.exclusiveMaintenance, exclusiveMaintenance: config.exclusiveMaintenance }, { run, onProgress: event => persistProgress(progressFd, event) });
				receipt.maintenance.result = result;
			}
			receipt.maintenance.status = config.exclusiveMaintenance ? "completed" : "proposed";
		}
	} catch (error) {
		receipt.maintenance = { ...receipt.maintenance, status: "refused", error: error?.code ?? "BUILD_WORKFLOW_FAILED", ...(error?.report ? { result: error.report } : {}) };
	} finally {
		for (const fd of [source?.fd, reportFd, inputFd, logFd, progressFd]) if (fd !== undefined) withClose(fd);
		writeJson(receiptFile, receipt);
	}
	const buildFailed = receipt.build.status === "failed", maintenanceFailed = receipt.maintenance.status === "refused";
	const exitCode = receipt.build.cancelRequested ? ({ SIGINT: 130, SIGTERM: 143, SIGHUP: 129 }[receipt.build.cancelSignal] ?? 1) : buildFailed ? (Number.isInteger(receipt.build.exitCode) && receipt.build.exitCode > 0 ? receipt.build.exitCode : 1) : maintenanceFailed ? 2 : 0;
	emit({ phase: "build-finished", buildStatus: receipt.build.status, maintenanceStatus: receipt.maintenance.status, exitCode, receiptFile });
	return { exitCode, receipt };
}
function withClose(fd) { try { fs.closeSync(fd); } catch { /* An error path may have closed the descriptor already. */ } }

export function lockArguments(options) {
	const invocation = `const m=await import(process.argv[1]);const result=await m.runBuild(JSON.parse(process.argv[2]));process.exitCode=result.exitCode;`;
	return ["--exclusive", "--nonblock", "--no-fork", path.join(ROOT, ".release-update.lock"), process.execPath, "--input-type=module", "-e", invocation, pathToFileURL(SELF).href, JSON.stringify(options)];
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
	try {
		if (process.argv.length === 3 && process.argv[2] === "--help") console.log(HELP);
		else {
			const options = parseArguments(process.argv.slice(2));
			const child = spawn("flock", lockArguments(options), { stdio: "inherit" });
			const handlers = new Map(); let cancelSignal = null;
			for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
				const handler = () => { cancelSignal ??= signal; child.kill(signal); };
				handlers.set(signal, handler); process.on(signal, handler);
			}
			const removeHandlers = () => { for (const [signal, handler] of handlers) process.removeListener(signal, handler); };
			child.once("error", () => { removeHandlers(); console.error(JSON.stringify({ ok: false, error: "BUILD_LOCK_UNAVAILABLE" })); process.exitCode = 2; });
			child.once("exit", (status, signal) => { removeHandlers(); process.exitCode = cancelSignal ? ({ SIGINT: 130, SIGTERM: 143, SIGHUP: 129 }[cancelSignal] ?? 1) : signal ? 1 : status ?? 2; });
		}
	} catch (error) { console.error(JSON.stringify({ ok: false, error: error?.code ?? "BUILD_OPTIONS_FAILED", usage: HELP })); process.exitCode = 2; }
}
