/**
 * Remove only explicitly selected, log-proven classic LearnHarness build images.
 * Default: read-only plan. No containers, volumes, caches or learner files are removed.
 * See BUILD_IMAGE_CLEANUP.md for the trust boundary and interruption procedure.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const IMAGE_ID = /^sha256:[a-f0-9]{64}$/;
const CONTAINER_ID = /^[a-f0-9]{64}$/;
const MAX_LOG_BYTES = 32 * 1024 * 1024;
const MAX_OBJECTS = 10_000;
const TEMPORARY_REPOSITORY = /^learnharness-build-cleanup\/[a-f0-9]{32}:temporary$/;
const CONTAINER_PROJECTION = '{"Id":{{json .Id}},"Image":{{json .Image}},"MountTypes":[{{range $i, $mount := .Mounts}}{{if $i}},{{end}}{{json $mount.Type}}{{end}}]}';
const HELP = "Usage: node scripts/cleanup-build-images.mjs --log /absolute/build.log [--log ...] --candidate sha256:<64 hex> [--candidate ...] --protect sha256:<64 hex> [--protect ...] [--apply --exclusive-maintenance]";

/** @typedef {{ id: string, evidence: { logSha256: string, line: number, step: number }[] }} PlannedImage */
/** @typedef {{ reference: string, imageId: string }} PendingReference */
/** @typedef {{ version: number, dryRun: boolean, exclusiveMaintenanceAcknowledged: boolean, planned: PlannedImage[], removed: string[], protectedIds: string[], checkedImages: number, checkedContainers: number, reclaimedBytes: null, temporaryReference: PendingReference | null }} CleanupReport */
/** @typedef {{ event: string, reference: string, imageId: string }} ProgressEvent */

export class CleanupError extends Error {
	/** @type {CleanupReport | undefined} */
	report;
	constructor(code, imageId) {
		super(code);
		this.name = "CleanupError";
		this.code = code;
		if (imageId) this.imageId = imageId;
	}
}
function requireCondition(condition, code, id) {
	if (!condition) throw new CleanupError(code, id);
}
const unique = values => [...new Set(values)].sort();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const prefix = (a, b) => a.length <= b.length && a.every((layer, index) => layer === b[index]);

export function validateOptions({ logs, candidates, protectedIds, apply = false, exclusiveMaintenance = false }) {
	for (const [values, maximum] of [[logs, 32], [candidates, 128], [protectedIds, 256]]) {
		requireCondition(Array.isArray(values) && values.length > 0 && values.length <= maximum && unique(values).length === values.length, "INVALID_OPTIONS");
	}
	requireCondition(typeof apply === "boolean" && typeof exclusiveMaintenance === "boolean" && logs.every(file => typeof file === "string" && path.isAbsolute(file)), "INVALID_OPTIONS");
	requireCondition(!apply || exclusiveMaintenance, "EXCLUSIVE_MAINTENANCE_REQUIRED");
	requireCondition([...candidates, ...protectedIds].every(id => typeof id === "string" && IMAGE_ID.test(id)), "FULL_IMAGE_IDS_REQUIRED");
	requireCondition(candidates.every(id => !protectedIds.includes(id)), "CANDIDATE_IS_EXPLICITLY_PROTECTED");
	return { logs: [...logs], candidates: [...candidates], protectedIds: [...protectedIds], apply, exclusiveMaintenance };
}

/** Logs are operator-designated evidence, never a source of IDs to delete. */
export function parseClassicBuildLog(text) {
	requireCondition(typeof text === "string" && Buffer.byteLength(text) <= MAX_LOG_BYTES && !text.includes("\0"), "INVALID_BUILD_LOG");
	const records = [];
	let step, total, hasOutput = false;
	for (const [index, original] of text.split("\n").entries()) {
		const line = original.replace(/\r+$/, "");
		const instruction = /^Step ([1-9][0-9]*)\/([1-9][0-9]*) : ([A-Z]+)(?:\s|$)/.exec(line);
		if (instruction) {
			const next = Number(instruction[1]), count = Number(instruction[2]);
			requireCondition(Number.isSafeInteger(count) && next <= count && (step === undefined ? next === 1 : next === step + 1 && count === total && hasOutput), "AMBIGUOUS_BUILD_LOG");
			step = next; total = count; hasOutput = false;
			records.push({ step, instruction: instruction[3], line: index + 1 });
			continue;
		}
		const output = /^ ---> (?:sha256:)?([a-f0-9]{12}|[a-f0-9]{64})$/.exec(line);
		if (output) {
			requireCondition(step !== undefined && !hasOutput, "AMBIGUOUS_BUILD_LOG");
			hasOutput = true;
			Object.assign(records.at(-1), { prefix: output[1], line: index + 1 });
		}
		// A second/interleaved build or malformed step is never interpreted loosely.
		if (line.startsWith("Step ") && !instruction) throw new CleanupError("AMBIGUOUS_BUILD_LOG");
	}
	requireCondition(records.length > 0, "CLASSIC_BUILD_LOG_REQUIRED");
	return records.filter(record => record.prefix && record.instruction !== "FROM");
}

function logFingerprint(stat) {
	return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].map(String);
}
export function readEvidence(logs) {
	return logs.map(filename => {
		let descriptor;
		try {
			const named = fs.lstatSync(filename, { bigint: true });
			requireCondition(named.isFile() && !named.isSymbolicLink(), "INVALID_BUILD_LOG_FILE");
			descriptor = fs.openSync(filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
			const before = fs.fstatSync(descriptor, { bigint: true });
			requireCondition(before.isFile() && before.size > 0n && before.size <= BigInt(MAX_LOG_BYTES), "INVALID_BUILD_LOG_FILE");
			requireCondition(same(logFingerprint(named), logFingerprint(before)), "BUILD_LOG_CHANGED");
			const bytes = Buffer.alloc(Number(before.size));
			let offset = 0;
			while (offset < bytes.length) {
				const count = fs.readSync(descriptor, bytes, offset, bytes.length - offset, offset);
				requireCondition(count > 0, "BUILD_LOG_CHANGED");
				offset += count;
			}
			requireCondition(same(logFingerprint(before), logFingerprint(fs.fstatSync(descriptor, { bigint: true }))) && same(logFingerprint(before), logFingerprint(fs.lstatSync(filename, { bigint: true }))), "BUILD_LOG_CHANGED");
			return { filename, sha256: createHash("sha256").update(bytes).digest("hex"), records: parseClassicBuildLog(bytes.toString("utf8")) };
		} catch (error) {
			if (error instanceof CleanupError) throw error;
			throw new CleanupError("BUILD_LOG_UNREADABLE");
		} finally { if (descriptor !== undefined) fs.closeSync(descriptor); }
	});
}

/** Capture subprocess output privately. Neither inspect JSON nor Docker stderr is echoed. */
export function dockerCommand(args) {
	const result = spawnSync("docker", args, { encoding: "utf8", timeout: 30_000, maxBuffer: 32 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
	if (result.error || result.status !== 0) throw new CleanupError("DOCKER_COMMAND_FAILED");
	return result.stdout;
}
function objectIds(output, pattern) {
	requireCondition(typeof output === "string", "INVALID_DOCKER_RESPONSE");
	const ids = output.trim() ? output.trim().split(/\r?\n/) : [];
	requireCondition(ids.length <= MAX_OBJECTS && ids.every(id => pattern.test(id)), "INVALID_DOCKER_RESPONSE");
	return unique(ids);
}
function inspected(run, kind, ids) {
	const results = [];
	for (let start = 0; start < ids.length; start += 64) {
		const batch = ids.slice(start, start + 64);
		let values;
		try {
			// Container projection deliberately excludes environment, mounts and account data.
			const text = kind === "container"
				? run([kind, "inspect", "--format", CONTAINER_PROJECTION, ...batch])
				: run([kind, "inspect", ...batch]);
			values = kind === "container" ? text.trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line)) : JSON.parse(text);
		} catch (error) {
			if (error instanceof CleanupError) throw error;
			throw new CleanupError("INVALID_DOCKER_RESPONSE");
		}
		requireCondition(Array.isArray(values) && values.length === batch.length && same(unique(values.map(value => value?.Id)), batch), "INCOMPLETE_DOCKER_INVENTORY");
		results.push(...values);
	}
	return results;
}
export function readSnapshot(run = dockerCommand) {
	const images = objectIds(run(["image", "ls", "--all", "--quiet", "--no-trunc"]), IMAGE_ID);
	const containers = objectIds(run(["container", "ls", "--all", "--quiet", "--no-trunc"]), CONTAINER_ID);
	const snapshot = { images: inspected(run, "image", images), containers: inspected(run, "container", containers) };
	// Fail closed if object membership changed while collecting the graph.
	requireCondition(same(images, objectIds(run(["image", "ls", "--all", "--quiet", "--no-trunc"]), IMAGE_ID)) && same(containers, objectIds(run(["container", "ls", "--all", "--quiet", "--no-trunc"]), CONTAINER_ID)), "DOCKER_INVENTORY_CHANGED");
	return normalizeSnapshot(snapshot);
}

export function normalizeSnapshot(snapshot) {
	requireCondition(Array.isArray(snapshot?.images) && Array.isArray(snapshot?.containers), "INCOMPLETE_DOCKER_INVENTORY");
	const images = new Map();
	for (const image of snapshot.images) {
		requireCondition(image && IMAGE_ID.test(image.Id) && !images.has(image.Id), "INCOMPLETE_DOCKER_INVENTORY");
		const tags = image.RepoTags, digests = image.RepoDigests, layers = image.RootFS?.Layers;
		for (const refs of [tags, digests]) requireCondition(refs === null || Array.isArray(refs) && refs.every(ref => typeof ref === "string" && ref.length > 0 && !/[\s\0]/.test(ref)) && unique(refs).length === refs.length, "INCOMPLETE_IMAGE_REFERENCES", image.Id);
		requireCondition(image.RootFS?.Type === "layers" && Array.isArray(layers) && layers.every(id => IMAGE_ID.test(id)), "INCOMPLETE_IMAGE_LAYERS", image.Id);
		const hasParent = Object.hasOwn(image, "Parent");
		requireCondition(!hasParent || image.Parent === "" || IMAGE_ID.test(image.Parent), "INCOMPLETE_IMAGE_PARENT", image.Id);
		images.set(image.Id, { id: image.Id, parent: hasParent ? image.Parent : null, tags: unique(tags ?? []), digests: unique(digests ?? []), layers: [...layers] });
	}
	const references = new Set();
	for (const image of images.values()) {
		for (const reference of [...image.tags, ...image.digests]) {
			requireCondition(!references.has(reference), "AMBIGUOUS_IMAGE_REFERENCE"); references.add(reference);
		}
		if (image.parent) {
			const parent = images.get(image.parent);
			requireCondition(parent && prefix(parent.layers, image.layers), "INCOMPLETE_IMAGE_GRAPH", image.id);
		}
		const ancestors = new Set([image.id]);
		let parent = image.parent;
		while (parent) {
			requireCondition(!ancestors.has(parent) && images.has(parent), "INCOMPLETE_IMAGE_GRAPH", image.id);
			ancestors.add(parent); parent = images.get(parent).parent;
		}
	}
	const containers = [];
	for (const container of snapshot.containers) {
		requireCondition(container && CONTAINER_ID.test(container.Id) && IMAGE_ID.test(container.Image) && images.has(container.Image) && Array.isArray(container.MountTypes) && container.MountTypes.every(type => typeof type === "string") && !containers.some(value => value.id === container.Id), "INCOMPLETE_CONTAINER_INVENTORY");
		// An image mount can pin an image unrelated to the container's Image.
		// Inspect exposes its original name, which may have been retagged; do
		// not guess the pinned content ID or rely on the current name mapping.
		requireCondition(!container.MountTypes.includes("image"), "IMAGE_MOUNT_CONSUMERS_REQUIRE_MANUAL_REVIEW");
		containers.push({ id: container.Id, image: container.Image });
	}
	return { images, containers };
}

function anchors(snapshot, protectedIds) {
	for (const id of protectedIds) requireCondition(snapshot.images.has(id), "PROTECTED_IMAGE_MISSING", id);
	const ids = unique([...protectedIds, ...snapshot.containers.map(container => container.image), ...[...snapshot.images.values()].filter(image => image.tags.length || image.digests.length).map(image => image.id)]);
	return ids.map(id => snapshot.images.get(id));
}
function verifyAnchors(snapshot, baseline) {
	for (const image of baseline) requireCondition(same(snapshot.images.get(image.id), image), "PROTECTED_IMAGE_CHANGED", image.id);
}
function provenance(id, snapshot, evidence) {
	const matches = [];
	for (const log of evidence) for (const record of log.records) {
		if (!id.slice(7).startsWith(record.prefix)) continue;
		const possible = [...snapshot.images.keys()].filter(value => value.slice(7).startsWith(record.prefix));
		requireCondition(possible.length === 1 && possible[0] === id, "AMBIGUOUS_LOG_IMAGE_ID", id);
		matches.push({ logSha256: log.sha256, line: record.line, step: record.step });
	}
	requireCondition(matches.length > 0, "IMAGE_NOT_PROVEN_BY_BUILD_LOG", id);
	return matches;
}

export function planCleanup(snapshot, { candidates, protectedIds }, evidence, temporaryReference) {
	const selected = new Set(candidates), protectedAncestors = new Set();
	const roots = anchors(snapshot, protectedIds).filter(image => !temporaryReference || image.tags.some(tag => tag !== temporaryReference) || image.digests.length || protectedIds.includes(image.id) || snapshot.containers.some(container => container.image === image.id));
	for (const root of roots) {
		let id = root.id;
		while (id) { protectedAncestors.add(id); id = snapshot.images.get(id).parent; }
	}
	for (const id of candidates) {
		const image = snapshot.images.get(id);
		requireCondition(image, "CANDIDATE_IMAGE_MISSING", id);
		provenance(id, snapshot, evidence);
		requireCondition(!protectedAncestors.has(id) && !image.tags.some(tag => tag !== temporaryReference) && image.digests.length === 0, "CANDIDATE_IS_REFERENCED", id);
		requireCondition(image.parent !== null, "CANDIDATE_PARENT_UNAVAILABLE", id);
		for (const other of snapshot.images.values()) {
			if (selected.has(other.id)) continue;
			// Layer-prefix protection also covers external descendants with no Parent.
			requireCondition(other.parent !== id && !prefix(image.layers, other.layers), "EXTERNAL_IMAGE_DEPENDENCY", id);
		}
	}
	const ordered = [], remaining = new Set(candidates);
	while (remaining.size) {
		const leaves = [...remaining].filter(id => ![...remaining].some(other => snapshot.images.get(other).parent === id)).sort();
		requireCondition(leaves.length > 0, "INCOMPLETE_IMAGE_GRAPH");
		for (const id of leaves) { ordered.push(id); remaining.delete(id); }
	}
	return ordered.map(id => ({ id, evidence: provenance(id, snapshot, evidence) }));
}

/** Pure proposal for a build wrapper's explicitly collected full IDs. Never
 * derives IDs from logs or a global inventory diff. Prove ALL inputs before
 * retaining protected/dependent images, so filtering cannot hide bad evidence.
 * Unsupported metadata and ambiguous provenance still refuse the whole lot.
 * @param {ReturnType<typeof readSnapshot>} snapshot
 * @param {{ candidates: string[], protectedIds: string[] }} selection
 * @param {ReturnType<typeof readEvidence>} evidence
 * @returns {{ planned: PlannedImage[], retained: { id: string, reason: string }[] }}
 */
export function proposeCleanupCandidates(snapshot, { candidates, protectedIds }, evidence) {
	for (const [values, minimum, maximum] of [[candidates, 0, 128], [protectedIds, 1, 256]]) {
		requireCondition(Array.isArray(values) && values.length >= minimum && values.length <= maximum && unique(values).length === values.length && values.every(id => typeof id === "string" && IMAGE_ID.test(id)), "FULL_IMAGE_IDS_REQUIRED");
	}
	anchors(snapshot, protectedIds);
	for (const id of candidates) {
		requireCondition(snapshot.images.has(id), "CANDIDATE_IMAGE_MISSING", id);
		provenance(id, snapshot, evidence);
	}
	const remaining = [...candidates], retained = [];
	while (remaining.length) {
		try { return { planned: planCleanup(snapshot, { candidates: remaining, protectedIds }, evidence), retained }; }
		catch (error) {
			if (!(error instanceof CleanupError) || !["CANDIDATE_IS_REFERENCED", "EXTERNAL_IMAGE_DEPENDENCY"].includes(error.code) || !remaining.includes(error.imageId)) throw error;
			remaining.splice(remaining.indexOf(error.imageId), 1);
			retained.push({ id: error.imageId, reason: error.code });
		}
	}
	return { planned: [], retained };
}

/** The only deletion target is our unique repository reference, never an image ID.
 * Foreign references/consumers/children use Docker's native conflict handling.
 * A retained image stops the batch; an interruption may leave our tag for review.
 * @param {{ logs: string[], candidates: string[], protectedIds: string[], apply?: boolean, exclusiveMaintenance?: boolean }} input
 * @param {{ run?: (args: string[]) => string, newReference?: () => string, onProgress?: (event: ProgressEvent) => void }} [dependencies]
 */
export function cleanupBuildImages(input, { run = dockerCommand, newReference = () => `learnharness-build-cleanup/${randomUUID().replaceAll("-", "")}:temporary`, onProgress = () => {} } = {}) {
	const options = validateOptions(input), evidence = readEvidence(options.logs);
	const initial = readSnapshot(run), baseline = anchors(initial, options.protectedIds);
	const plan = planCleanup(initial, options, evidence);
	/** @type {CleanupReport} */
	const report = { version: 1, dryRun: !options.apply, exclusiveMaintenanceAcknowledged: options.exclusiveMaintenance, planned: plan, removed: [], protectedIds: [...options.protectedIds], checkedImages: initial.images.size, checkedContainers: initial.containers.length, reclaimedBytes: null, temporaryReference: null };
	if (!options.apply) return report;
	try {
		for (const item of plan) {
			const currentEvidence = readEvidence(options.logs);
			requireCondition(same(currentEvidence, evidence), "BUILD_LOG_CHANGED");
			let snapshot = readSnapshot(run);
			verifyAnchors(snapshot, baseline);
			const remaining = plan.filter(value => !report.removed.includes(value.id)).map(value => value.id);
			const currentPlan = planCleanup(snapshot, { ...options, candidates: remaining }, evidence);
			requireCondition(currentPlan.some(value => value.id === item.id) && ![...snapshot.images.values()].some(image => image.parent === item.id), "BUILD_GRAPH_CHANGED", item.id);
			const reference = newReference();
			const repository = reference.slice(0, -":temporary".length);
			requireCondition(TEMPORARY_REPOSITORY.test(reference) && ![...snapshot.images.values()].some(image => [...image.tags, ...image.digests].some(ref => ref.startsWith(repository + ":") || ref.startsWith(repository + "@"))), "TEMPORARY_REFERENCE_COLLISION");
			// Reserve a unique repository, not just a tag in a shared repository:
			// Docker can remove canonical digest refs from the same repository.
			report.temporaryReference = { reference, imageId: item.id };
			// Log ownership BEFORE mutation so a killed CLI still leaves a usable
			// receipt in its captured output. The reference may not yet exist.
			onProgress({ event: "temporary-reference-pending", ...report.temporaryReference });
			run(["image", "tag", item.id, reference]);
			snapshot = readSnapshot(run);
			verifyAnchors(snapshot, baseline);
			requireCondition(snapshot.images.get(item.id)?.tags.includes(reference), "TEMPORARY_REFERENCE_CHANGED", item.id);
			planCleanup(snapshot, { ...options, candidates: remaining }, evidence, reference);
			run(["image", "rm", "--no-prune", reference]);
			snapshot = readSnapshot(run);
			verifyAnchors(snapshot, baseline);
			if (![...snapshot.images.values()].some(image => image.tags.includes(reference))) report.temporaryReference = null;
			requireCondition(!snapshot.images.has(item.id), "IMAGE_RETAINED_AFTER_REMOVE", item.id);
			report.removed.push(item.id);
		}
		return report;
	} catch (error) {
		// No retry by ID, automatic recovery sweep, or deletion of a tag whose
		// ownership can no longer be established. Report exactly our pending tag.
		const failure = error instanceof CleanupError ? error : new CleanupError("CLEANUP_INTERRUPTED");
		failure.report = report;
		throw failure;
	}
}

export function parseArguments(args) {
	const options = { logs: [], candidates: [], protectedIds: [], apply: false, exclusiveMaintenance: false };
	for (let index = 0; index < args.length; index++) {
		const argument = args[index];
		if (argument === "--apply") { requireCondition(!options.apply, "INVALID_OPTIONS"); options.apply = true; continue; }
		if (argument === "--exclusive-maintenance") { requireCondition(!options.exclusiveMaintenance, "INVALID_OPTIONS"); options.exclusiveMaintenance = true; continue; }
		const key = { "--log": "logs", "--candidate": "candidates", "--protect": "protectedIds" }[argument];
		requireCondition(key && typeof args[index + 1] === "string" && !args[index + 1].startsWith("--"), "INVALID_OPTIONS");
		options[key].push(args[++index]);
	}
	return validateOptions(options);
}

function writeJsonSync(descriptor, value) {
	const bytes = Buffer.from(JSON.stringify(value) + "\n");
	let offset = 0;
	while (offset < bytes.length) {
		const written = fs.writeSync(descriptor, bytes, offset, bytes.length - offset);
		requireCondition(written > 0, "OWNERSHIP_RECEIPT_NOT_WRITTEN");
		offset += written;
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
	if (same(process.argv.slice(2), ["--help"])) console.log(HELP);
	else {
		try { console.log(JSON.stringify({ ok: true, ...cleanupBuildImages(parseArguments(process.argv.slice(2)), { onProgress: event => writeJsonSync(2, event) }) })); }
		catch (error) {
			const failure = error instanceof CleanupError ? error : new CleanupError("CLEANUP_FAILED");
			console.error(JSON.stringify({ ok: false, error: failure.code, ...(failure.imageId ? { imageId: failure.imageId } : {}), ...(failure.report ? { report: failure.report } : {}) }));
			process.exitCode = 1;
		}
	}
}
