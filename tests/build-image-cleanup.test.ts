import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import * as path from "node:path";
import test from "node:test";
import { CleanupError, cleanupBuildImages, normalizeSnapshot, parseArguments, parseClassicBuildLog, proposeCleanupCandidates, readEvidence, readSnapshot } from "../scripts/cleanup-build-images.mjs";

const id = (name: string) => "sha256:" + createHash("sha256").update(name).digest("hex");
const cid = (name: string) => id(name).slice(7);
const short = (value: string) => value.slice(7, 19);
const temporary = "learnharness-build-cleanup/0123456789abcdef0123456789abcdef:temporary";
const ids = { base: id("base"), active: id("active"), stable: id("stable"), gateway: id("gateway"), other: id("other project"), parent: id("own build parent"), leaf: id("own build leaf"), external: id("external child") };
const layers = { base: id("base layer"), build: id("build source layer"), leaf: id("compiled build layer"), active: id("runtime layer"), stable: id("stable runtime layer"), gateway: id("gateway layer"), other: id("other project layer"), external: id("external child layer") };
type Image = { Id: string; Parent?: string; RepoTags: string[] | null; RepoDigests: string[] | null; RootFS: { Type: string; Layers: string[] }; Config?: unknown };
type Container = { Id: string; Image: string; State?: { Running: boolean }; MountTypes?: string[] };
type Progress = { event: string; reference: string; imageId: string };

function image(value: string, parent: string, imageLayers: string[], tags: string[] = []): Image {
	return { Id: value, Parent: parent, RepoTags: tags, RepoDigests: [], RootFS: { Type: "layers", Layers: imageLayers } };
}
function buildLog(parent = ids.parent, leaf = ids.leaf) {
	return [
		"Sending build context to Docker daemon  12MB\r\r",
		"Step 1/4 : FROM node:26 AS build", ` ---> ${short(ids.base)}`,
		"Step 2/4 : COPY . .", ` ---> ${short(parent)}`,
		"Step 3/4 : RUN npm run build && node scripts/build-server.mjs",
		` ---> Running in ${short(id("build container"))}`,
		"fixture compiler output", ` ---> Removed intermediate container ${short(id("build container"))}`,
		` ---> ${short(leaf)}`,
		"Step 4/4 : FROM runtime-base AS runtime", ` ---> ${short(ids.active)}`,
	].join("\n");
}

/** Native-like repository-reference semantics; ID removal is intentionally unsupported. */
class FakeDocker {
	images = new Map<string, Image>([
		[ids.base, image(ids.base, "", [layers.base], ["node:26"])],
		[ids.active, image(ids.active, ids.base, [layers.base, layers.active], ["learnharness-personal:active"])],
		[ids.stable, image(ids.stable, ids.base, [layers.base, layers.stable], ["learnharness-personal:stable"])],
		[ids.gateway, image(ids.gateway, ids.base, [layers.base, layers.gateway], ["learnharness-gateway:active"])],
		[ids.other, image(ids.other, ids.base, [layers.base, layers.other], ["another-project:keep"])],
		[ids.parent, image(ids.parent, ids.base, [layers.base, layers.build])],
		[ids.leaf, image(ids.leaf, ids.parent, [layers.base, layers.build, layers.leaf])],
	]);
	containers = new Map<string, Container>([[cid("other container"), { Id: cid("other container"), Image: ids.other, State: { Running: false } }]]);
	calls: string[][] = [];
	beforeCall: ((args: string[], fake: FakeDocker) => void) | undefined;
	mutations() { return this.calls.filter(args => args[1] === "tag" || args[1] === "rm"); }
	run = (args: string[]): string => {
		this.calls.push([...args]); this.beforeCall?.(args, this);
		const [kind, action] = args;
		if (action === "ls") {
			assert.deepEqual(args, [kind, "ls", "--all", "--quiet", "--no-trunc"]);
			return [...(kind === "image" ? this.images : this.containers).keys()].join("\n");
		}
		if (action === "inspect") {
			if (kind === "image") return JSON.stringify(args.slice(2).map(value => this.images.get(value)));
			assert.equal(kind, "container"); assert.equal(args[2], "--format");
			assert.equal(args[3], '{"Id":{{json .Id}},"Image":{{json .Image}},"MountTypes":[{{range $i, $mount := .Mounts}}{{if $i}},{{end}}{{json $mount.Type}}{{end}}]}');
			return args.slice(4).map(value => { const container = this.containers.get(value)!; return JSON.stringify({ Id: container.Id, Image: container.Image, MountTypes: container.MountTypes ?? [] }); }).join("\n");
		}
		if (kind === "image" && action === "tag") {
			assert.equal(args.length, 4); assert.match(args[2]!, /^sha256:[a-f0-9]{64}$/);
			const current = this.images.get(args[2]!)!;
			assert.ok(current); current.RepoTags = [...(current.RepoTags ?? []), args[3]!];
			return "";
		}
		if (kind === "image" && action === "rm") {
			assert.equal(args.length, 4); assert.equal(args[2], "--no-prune");
			assert.match(args[3]!, /^learnharness-build-cleanup\/[a-f0-9]{32}:temporary$/);
			const current = [...this.images.values()].find(value => value.RepoTags?.includes(args[3]!));
			assert.ok(current, "Only the owned reference is removed");
			const otherReferences = (current.RepoTags?.length ?? 0) + (current.RepoDigests?.length ?? 0) > 1;
			const used = [...this.containers.values()].some(value => value.Image === current.Id);
			if (used && !otherReferences) throw new CleanupError("DOCKER_COMMAND_FAILED");
			current.RepoTags = current.RepoTags!.filter(value => value !== args[3]);
			if (!current.RepoTags.length && !current.RepoDigests?.length && !used && ![...this.images.values()].some(value => value.Parent === current.Id)) this.images.delete(current.Id);
			return "";
		}
		throw new Error("Unexpected Docker operation: " + args.join(" "));
	};
}

function fixture(run: (docker: FakeDocker, options: { logs: string[]; candidates: string[]; protectedIds: string[]; apply: boolean; exclusiveMaintenance: boolean }, logfile: string) => void) {
	const directory = mkdtempSync(path.join(tmpdir(), "lh-build-cleanup-")), logfile = path.join(directory, "build.log");
	writeFileSync(logfile, buildLog(), { mode: 0o600 });
	try { run(new FakeDocker(), { logs: [logfile], candidates: [ids.parent, ids.leaf], protectedIds: [ids.active, ids.stable, ids.gateway], apply: false, exclusiveMaintenance: true }, logfile); }
	finally { rmSync(directory, { recursive: true, force: true }); }
}
function failure(code: string) {
	return (error: unknown) => error instanceof CleanupError && error.code === code;
}
function unchanged(docker: FakeDocker) {
	return JSON.stringify({ images: [...docker.images], containers: [...docker.containers] });
}

test("default plan is read-only, ordered leaves first, and reveals no inspect configuration", () => {
	fixture((docker, options) => {
		docker.images.get(ids.other)!.Config = { Env: ["PRIVATE_FIXTURE_TOKEN=do-not-report"] };
		const before = unchanged(docker), result = cleanupBuildImages(options, { run: docker.run });
		assert.deepEqual(result.planned.map((value: { id: string }) => value.id), [ids.leaf, ids.parent]);
		assert.equal(result.dryRun, true); assert.equal(result.reclaimedBytes, null);
		assert.deepEqual(result.removed, []); assert.equal(result.temporaryReference, null);
		assert.equal(unchanged(docker), before); assert.deepEqual(docker.mutations(), []);
		assert.ok(result.planned.every((value: { evidence: { logSha256: string; line: number; step: number }[] }) => value.evidence.every(proof => /^[a-f0-9]{64}$/.test(proof.logSha256) && proof.line > 0 && proof.step > 1)));
		assert.doesNotMatch(JSON.stringify(result), /PRIVATE_FIXTURE_TOKEN|do-not-report/);
	});
});

test("apply removes only owned temporary references, rechecks between leaves, and preserves all external state", () => {
	fixture((docker, options) => {
		const protectedBefore = options.protectedIds.map(value => structuredClone(docker.images.get(value)));
		const othersBefore = structuredClone([docker.images.get(ids.base), docker.images.get(ids.other), [...docker.containers]]);
		let referenceCount = 0;
		const events: Progress[] = [];
		const result = cleanupBuildImages({ ...options, apply: true }, { run: docker.run, newReference: () => `learnharness-build-cleanup/${(++referenceCount).toString(16).padStart(32, "0")}:temporary`, onProgress: (event: Progress) => events.push(event) });
		assert.deepEqual(result.removed, [ids.leaf, ids.parent]); assert.equal(result.temporaryReference, null);
		assert.equal(events.length, 2); assert.ok(events.every(event => event.event === "temporary-reference-pending"));
		assert.deepEqual(options.protectedIds.map(value => docker.images.get(value)), protectedBefore);
		assert.deepEqual([docker.images.get(ids.base), docker.images.get(ids.other), [...docker.containers]], othersBefore);
		assert.equal(docker.mutations().length, 4);
		const firstRemove = docker.calls.findIndex(args => args[1] === "rm"), secondTag = docker.calls.findLastIndex(args => args[1] === "tag");
		assert.ok(docker.calls.slice(firstRemove + 1, secondTag).some(args => args[1] === "inspect"));
		assert.ok(!docker.images.has(ids.leaf) && !docker.images.has(ids.parent));
	});
});

test("independent build branches remain deletable when a first removal exposes a differently sorted parent", () => {
	fixture((docker, options, logfile) => {
		const parent = "sha256:" + "0".repeat(64), leaf = "sha256:" + "f".repeat(64);
		const branchLayer = id("independent branch"), branchLog = path.join(path.dirname(logfile), "second.log");
		docker.images.set(parent, image(parent, ids.base, [layers.base, branchLayer]));
		docker.images.set(leaf, image(leaf, parent, [layers.base, branchLayer, layers.external]));
		writeFileSync(branchLog, buildLog(parent, leaf));
		let references = 0;
		const result = cleanupBuildImages({ ...options, logs: [...options.logs, branchLog], candidates: [...options.candidates, parent, leaf], apply: true }, { run: docker.run, newReference: () => `learnharness-build-cleanup/${(++references).toString(16).padStart(32, "0")}:temporary` });
		assert.deepEqual(new Set(result.removed), new Set([ids.parent, ids.leaf, parent, leaf]));
		assert.equal(docker.mutations().length, 8);
	});
});

test("all candidates need explicit full IDs, protected refs, and designated absolute logs before any Docker call", () => {
	fixture((docker, options) => {
		for (const invalid of [
			{ ...options, candidates: [short(ids.leaf)] }, { ...options, protectedIds: [] },
			{ ...options, logs: ["build.log"] }, { ...options, candidates: [ids.leaf, ids.leaf] },
			{ ...options, protectedIds: [ids.leaf] },
		]) assert.throws(() => cleanupBuildImages(invalid, { run: docker.run }));
		assert.deepEqual(docker.calls, []);
		assert.throws(() => parseArguments(["--apply"]), failure("INVALID_OPTIONS"));
		assert.throws(() => parseArguments(["--force"]), failure("INVALID_OPTIONS"));
		assert.throws(() => parseArguments(["--log", "--apply"]), failure("INVALID_OPTIONS"));
		assert.throws(() => parseArguments(["--apply", "--apply"]), failure("INVALID_OPTIONS"));
		assert.deepEqual(parseArguments(["--log", options.logs[0]!, "--candidate", ids.leaf, "--protect", ids.active]), { logs: options.logs, candidates: [ids.leaf], protectedIds: [ids.active], apply: false, exclusiveMaintenance: false });
		assert.throws(() => cleanupBuildImages({ ...options, apply: true, exclusiveMaintenance: false }, { run: docker.run }), failure("EXCLUSIVE_MAINTENANCE_REQUIRED"));
		assert.deepEqual(docker.calls, []);
	});
});

test("ambiguous, interleaved, missing and unrelated log evidence never authorize a mutation", () => {
	fixture((docker, options, logfile) => {
		for (const content of ["#1 BuildKit output", buildLog() + "\nStep 1/4 : FROM other\n ---> " + short(ids.leaf), buildLog().replace("Step 3/4", "Step 4/4"), buildLog().replace(` ---> ${short(ids.leaf)}`, ""), buildLog().replace(` ---> ${short(ids.leaf)}`, ` ---> ${short(ids.other)}`)]) {
			writeFileSync(logfile, content);
			assert.throws(() => cleanupBuildImages({ ...options, apply: true }, { run: docker.run }));
		}
		assert.deepEqual(docker.mutations(), []);
		assert.deepEqual(parseClassicBuildLog(`Step 1/2 : FROM node\n ---> ${short(ids.base)}\nStep 2/2 : RUN false\n ---> Running in 0123456789ab\nfailed`), []);
	});
});

test("a FROM reference alone, ambiguous sha12 or absent candidate/protected image is refused", () => {
	fixture((docker, options, logfile) => {
		writeFileSync(logfile, `Step 1/1 : FROM own-cache\n ---> ${short(ids.leaf)}`);
		assert.throws(() => cleanupBuildImages({ ...options, candidates: [ids.leaf] }, { run: docker.run }), failure("IMAGE_NOT_PROVEN_BY_BUILD_LOG"));
		writeFileSync(logfile, buildLog());
		const collision = ids.leaf.slice(0, 19) + "f".repeat(52);
		docker.images.set(collision, image(collision, ids.base, [layers.base, layers.external]));
		assert.throws(() => cleanupBuildImages(options, { run: docker.run }), failure("AMBIGUOUS_LOG_IMAGE_ID"));
		docker.images.delete(collision); docker.images.delete(ids.leaf);
		assert.throws(() => cleanupBuildImages(options, { run: docker.run }), failure("CANDIDATE_IMAGE_MISSING"));
		docker.images.delete(ids.active);
		assert.throws(() => cleanupBuildImages(options, { run: docker.run }), failure("PROTECTED_IMAGE_MISSING"));
		assert.deepEqual(docker.mutations(), []);
	});
});

test("a full log hash proves the exact selected image despite an unrelated shared sha12", () => {
	fixture((docker, options, logfile) => {
		const collision = ids.leaf.slice(0, 19) + "f".repeat(52);
		docker.images.set(collision, image(collision, ids.base, [layers.base, layers.external]));
		writeFileSync(logfile, buildLog().replace(` ---> ${short(ids.leaf)}\n`, ` ---> ${ids.leaf}\n`));
		const result = cleanupBuildImages(options, { run: docker.run });
		assert.equal(result.planned[0]?.id, ids.leaf); assert.deepEqual(docker.mutations(), []);
	});
});

test("tagged or digested candidates and every stopped/running container remain protected", () => {
	for (const scenario of ["tag", "digest", "stopped", "running"]) fixture((docker, options) => {
		if (scenario === "tag") docker.images.get(ids.leaf)!.RepoTags = ["some-project:keep"];
		else if (scenario === "digest") docker.images.get(ids.leaf)!.RepoDigests = ["some-project@" + id("digest")];
		else docker.containers.set(cid(scenario), { Id: cid(scenario), Image: ids.leaf, State: { Running: scenario === "running" } });
		const before = unchanged(docker);
		assert.throws(() => cleanupBuildImages({ ...options, apply: true }, { run: docker.run }), failure("CANDIDATE_IS_REFERENCED"));
		assert.equal(unchanged(docker), before); assert.deepEqual(docker.mutations(), []);
	});
});

test("image mounts pinning an independently named image require manual review", () => {
	fixture((docker, options) => {
		docker.containers.get(cid("other container"))!.MountTypes = ["bind", "image"];
		assert.throws(() => cleanupBuildImages({ ...options, apply: true }, { run: docker.run }), failure("IMAGE_MOUNT_CONSUMERS_REQUIRE_MANUAL_REVIEW"));
		assert.deepEqual(docker.mutations(), []);
	});
});

test("build-wrapper proposal reuses guards to retain final/tagged images and their ancestors without mutations", () => {
	fixture((docker, options, logfile) => {
		docker.images.get(ids.leaf)!.RepoTags = ["learnharness-personal:just-built"];
		// A final protected image with absent legacy Parent can still be kept;
		// RootFS protects its source ancestors conservatively.
		delete docker.images.get(ids.leaf)!.Parent;
		const before = unchanged(docker);
		const result = proposeCleanupCandidates(readSnapshot(docker.run), { candidates: options.candidates, protectedIds: [...options.protectedIds, ids.leaf] }, readEvidence([logfile]));
		assert.deepEqual(result.planned, []);
		assert.deepEqual(new Set(result.retained.map(value => value.id)), new Set(options.candidates));
		assert.ok(result.retained.every(value => ["CANDIDATE_IS_REFERENCED", "EXTERNAL_IMAGE_DEPENDENCY"].includes(value.reason)));
		assert.equal(unchanged(docker), before); assert.deepEqual(docker.mutations(), []);
	});
});

test("build-wrapper proposal offers only log-proven unused intermediates and can be passed to strict apply", () => {
	fixture((docker, options, logfile) => {
		const final = id("new final image"), finalLayer = id("new final layer");
		docker.images.set(final, image(final, ids.base, [layers.base, finalLayer], ["learnharness-personal:new-final"]));
		writeFileSync(logfile, buildLog().replace("Step 4/4 : FROM runtime-base AS runtime", "Step 4/4 : COPY --from=build /app/.next/standalone ./").replace(new RegExp(`${short(ids.active)}$`), short(final)));
		const selection = { candidates: [...options.candidates, final], protectedIds: [...options.protectedIds, final] };
		const result = proposeCleanupCandidates(readSnapshot(docker.run), selection, readEvidence([logfile]));
		assert.deepEqual(result.planned.map(value => value.id), [ids.leaf, ids.parent]);
		assert.deepEqual(result.retained, [{ id: final, reason: "CANDIDATE_IS_REFERENCED" }]);
		assert.deepEqual(docker.mutations(), []);
		let references = 0;
		const applied = cleanupBuildImages({ ...options, candidates: result.planned.map(value => value.id), protectedIds: selection.protectedIds, apply: true }, { run: docker.run, newReference: () => `learnharness-build-cleanup/${(++references).toString(16).padStart(32, "0")}:temporary` });
		assert.deepEqual(applied.removed, [ids.leaf, ids.parent]); assert.ok(docker.images.has(final));
	});
});

test("proposal refuses unproven/ambiguous IDs or unsupported candidate graphs instead of silently filtering them", () => {
	fixture((docker, options, logfile) => {
		const snapshot = () => readSnapshot(docker.run), evidence = () => readEvidence([logfile]);
		assert.throws(() => proposeCleanupCandidates(snapshot(), { candidates: [...options.candidates, ids.other], protectedIds: options.protectedIds }, evidence()), failure("IMAGE_NOT_PROVEN_BY_BUILD_LOG"));
		const collision = ids.leaf.slice(0, 19) + "f".repeat(52);
		docker.images.set(collision, image(collision, ids.base, [layers.base, layers.external]));
		assert.throws(() => proposeCleanupCandidates(snapshot(), options, evidence()), failure("AMBIGUOUS_LOG_IMAGE_ID"));
		docker.images.delete(collision); delete docker.images.get(ids.leaf)!.Parent;
		assert.throws(() => proposeCleanupCandidates(snapshot(), options, evidence()), failure("CANDIDATE_PARENT_UNAVAILABLE"));
		assert.deepEqual(docker.mutations(), []);
	});
});

test("proposal validates protected IDs even with no selected outputs and never infers candidates from a global diff", () => {
	fixture((docker, options, logfile) => {
		const snapshot = readSnapshot(docker.run), evidence = readEvidence([logfile]);
		assert.deepEqual(proposeCleanupCandidates(snapshot, { ...options, candidates: [] }, evidence), { planned: [], retained: [] });
		assert.throws(() => proposeCleanupCandidates(snapshot, { candidates: [], protectedIds: [ids.external] }, evidence), failure("PROTECTED_IMAGE_MISSING"));
		assert.throws(() => proposeCleanupCandidates(snapshot, { candidates: [short(ids.leaf)], protectedIds: options.protectedIds }, evidence), failure("FULL_IMAGE_IDS_REQUIRED"));
		assert.deepEqual(docker.mutations(), []);
	});
});

test("external known or Parent-less descendants and identical-layer metadata images block deletion", () => {
	for (const scenario of ["known parent", "missing parent", "identical layers"]) fixture((docker, options) => {
		const child = image(ids.external, ids.leaf, [...docker.images.get(ids.leaf)!.RootFS.Layers, layers.external]);
		if (scenario === "missing parent") delete child.Parent;
		if (scenario === "identical layers") { delete child.Parent; child.RootFS.Layers.pop(); }
		docker.images.set(ids.external, child);
		assert.throws(() => cleanupBuildImages({ ...options, apply: true }, { run: docker.run }), failure("EXTERNAL_IMAGE_DEPENDENCY"));
		assert.deepEqual(docker.mutations(), []);
	});
});

test("unselected own children and tagged descendants preserve their ancestors", () => {
	fixture((docker, options) => {
		assert.throws(() => cleanupBuildImages({ ...options, candidates: [ids.parent], apply: true }, { run: docker.run }), failure("EXTERNAL_IMAGE_DEPENDENCY"));
		docker.images.get(ids.leaf)!.RepoTags = ["learnharness-personal:rollback"];
		assert.throws(() => cleanupBuildImages({ ...options, apply: true }, { run: docker.run }), failure("CANDIDATE_IS_REFERENCED"));
		assert.deepEqual(docker.mutations(), []);
	});
});

test("missing metadata, unresolved/cyclic parents and incompatible layer ancestry fail closed", () => {
	for (const scenario of ["references", "layers", "candidate parent", "unknown parent", "cycle", "wrong layers"]) fixture((docker, options) => {
		const leaf = docker.images.get(ids.leaf)!;
		if (scenario === "references") delete (leaf as Partial<Image>).RepoDigests;
		if (scenario === "layers") leaf.RootFS.Type = "unknown";
		if (scenario === "candidate parent") delete leaf.Parent;
		if (scenario === "unknown parent") leaf.Parent = ids.external;
		if (scenario === "cycle") { docker.images.get(ids.parent)!.Parent = ids.leaf; docker.images.get(ids.parent)!.RootFS.Layers = [...leaf.RootFS.Layers]; }
		if (scenario === "wrong layers") leaf.RootFS.Layers = [layers.other];
		assert.throws(() => cleanupBuildImages({ ...options, apply: true }, { run: docker.run }));
		assert.deepEqual(docker.mutations(), []);
	});
});

test("incomplete Docker inventories and changes during collection block even a simulation", () => {
	fixture((docker, options) => {
		const normal = docker.run;
		assert.throws(() => cleanupBuildImages(options, { run: (args: string[]) => args[0] === "image" && args[1] === "inspect" ? "[]" : normal(args) }), failure("INCOMPLETE_DOCKER_INVENTORY"));
		let lists = 0;
		docker.beforeCall = args => { if (args[0] === "image" && args[1] === "ls" && ++lists === 2) docker.images.delete(ids.leaf); };
		assert.throws(() => readSnapshot(docker.run), failure("DOCKER_INVENTORY_CHANGED"));
		assert.deepEqual(docker.mutations(), []);
		assert.throws(() => normalizeSnapshot({ images: [], containers: [{ Id: cid("missing image"), Image: ids.other }] }), failure("INCOMPLETE_CONTAINER_INVENTORY"));
	});
});

test("log symlinks and a log modified after the initial plan are refused", () => {
	fixture((docker, options, logfile) => {
		if (process.platform !== "win32") {
			const link = path.join(path.dirname(logfile), "linked.log"); symlinkSync(logfile, link);
			assert.throws(() => cleanupBuildImages({ ...options, logs: [link] }, { run: docker.run }), failure("INVALID_BUILD_LOG_FILE"));
		}
		let inspect = 0;
		docker.beforeCall = args => { if (args[0] === "image" && args[1] === "inspect" && ++inspect === 1) writeFileSync(logfile, buildLog() + "\nchanged"); };
		assert.throws(() => cleanupBuildImages({ ...options, apply: true }, { run: docker.run }), failure("BUILD_LOG_CHANGED"));
		assert.deepEqual(docker.mutations(), []);
	});
});

test("protected tag change and a new consumer before a later pass stop before mutation", () => {
	for (const scenario of ["protected tag", "new consumer"]) fixture((docker, options) => {
		let lists = 0;
		docker.beforeCall = args => {
			if (args[0] === "image" && args[1] === "ls" && ++lists === 3) {
				if (scenario === "protected tag") docker.images.get(ids.stable)!.RepoTags = ["learnharness-personal:changed"];
				else docker.containers.set(cid("new consumer"), { Id: cid("new consumer"), Image: ids.leaf });
			}
		};
		assert.throws(() => cleanupBuildImages({ ...options, apply: true }, { run: docker.run }), failure(scenario === "protected tag" ? "PROTECTED_IMAGE_CHANGED" : "CANDIDATE_IS_REFERENCED"));
		assert.deepEqual(docker.mutations(), []);
	});
});

test("a new single foreign tag in the final CLI race is preserved and prevents parent deletion", () => {
	fixture((docker, options) => {
		docker.beforeCall = args => { if (args[1] === "rm") docker.images.get(ids.leaf)!.RepoTags!.push("other-project:arrived-after-check"); };
		let caught: CleanupError | undefined;
		try { cleanupBuildImages({ ...options, apply: true }, { run: docker.run, newReference: () => temporary }); }
		catch (error) { assert.ok(error instanceof CleanupError); caught = error; }
		assert.equal(caught?.code, "IMAGE_RETAINED_AFTER_REMOVE"); assert.equal(caught?.report?.temporaryReference, null);
		assert.deepEqual(docker.images.get(ids.leaf)!.RepoTags, ["other-project:arrived-after-check"]);
		assert.ok(docker.images.has(ids.parent)); assert.equal(docker.mutations().filter(args => args[1] === "rm").length, 1);
	});
});

test("a foreign digest or unselected child arriving after the final check keeps the image", () => {
	for (const scenario of ["digest", "child"]) fixture((docker, options) => {
		docker.beforeCall = args => {
			if (args[1] === "rm") {
				if (scenario === "digest") docker.images.get(ids.leaf)!.RepoDigests = ["other-project@" + id("new digest")];
				else docker.images.set(ids.external, image(ids.external, ids.leaf, [...docker.images.get(ids.leaf)!.RootFS.Layers, layers.external]));
			}
		};
		assert.throws(() => cleanupBuildImages({ ...options, apply: true }, { run: docker.run, newReference: () => temporary }), failure("IMAGE_RETAINED_AFTER_REMOVE"));
		assert.ok(docker.images.has(ids.leaf) && docker.images.has(ids.parent));
		assert.deepEqual(docker.images.get(ids.leaf)!.RepoTags, []);
		if (scenario === "digest") assert.deepEqual(docker.images.get(ids.leaf)!.RepoDigests, ["other-project@" + id("new digest")]);
	});
});

test("a stopped/running container in the final CLI race is preserved, with the pending owned tag reported", () => {
	for (const running of [false, true]) fixture((docker, options) => {
		const progress: Progress[] = [];
		docker.beforeCall = args => { if (args[1] === "rm") docker.containers.set(cid("late consumer"), { Id: cid("late consumer"), Image: ids.leaf, State: { Running: running } }); };
		try { cleanupBuildImages({ ...options, apply: true }, { run: docker.run, newReference: () => temporary, onProgress: (event: Progress) => progress.push(event) }); assert.fail("must stop"); }
		catch (error) {
			assert.ok(error instanceof CleanupError); assert.equal(error.code, "DOCKER_COMMAND_FAILED");
			assert.ok(error.report);
			assert.deepEqual(error.report.temporaryReference, { reference: temporary, imageId: ids.leaf });
		}
		assert.equal(progress[0]?.reference, temporary); assert.ok(docker.containers.has(cid("late consumer")));
		assert.ok(docker.images.has(ids.leaf) && docker.images.has(ids.parent));
		assert.deepEqual(docker.images.get(ids.leaf)!.RepoTags, [temporary]);
	});
});

test("the temporary namespace is unique per repository; collision or interruption never triggers a recovery sweep", () => {
	for (const scenario of ["tag collision", "digest collision", "interrupted tag", "interrupted removal"]) fixture((docker, options) => {
		if (scenario === "tag collision") docker.images.get(ids.other)!.RepoTags!.push(temporary.replace(":temporary", ":something-else"));
		if (scenario === "digest collision") docker.images.get(ids.other)!.RepoDigests!.push(temporary.replace(":temporary", "@" + id("digest")));
		if (scenario === "interrupted tag" || scenario === "interrupted removal") docker.beforeCall = args => {
			if (args[1] === (scenario === "interrupted tag" ? "tag" : "rm")) throw new Error("PRIVATE_FIXTURE_TOKEN must not escape");
		};
		try { cleanupBuildImages({ ...options, apply: true }, { run: docker.run, newReference: () => temporary }); assert.fail("must refuse"); }
		catch (error) {
			assert.ok(error instanceof CleanupError);
			assert.equal(error.code, scenario.includes("collision") ? "TEMPORARY_REFERENCE_COLLISION" : "CLEANUP_INTERRUPTED");
			assert.doesNotMatch(JSON.stringify(error), /PRIVATE_FIXTURE_TOKEN/);
			if (scenario.includes("interrupted")) assert.deepEqual(error.report?.temporaryReference, { reference: temporary, imageId: ids.leaf });
		}
		assert.ok(docker.images.has(ids.leaf) && docker.images.has(ids.parent));
		if (scenario.includes("collision")) assert.deepEqual(docker.mutations(), []);
	});
});

test("a failed ownership receipt stops before creating any temporary reference", () => {
	fixture((docker, options) => {
		assert.throws(() => cleanupBuildImages({ ...options, apply: true }, { run: docker.run, newReference: () => temporary, onProgress: () => { throw new Error("fixture receipt unavailable"); } }), failure("CLEANUP_INTERRUPTED"));
		assert.deepEqual(docker.mutations(), []);
		assert.deepEqual(docker.images.get(ids.leaf)!.RepoTags, []);
	});
});

test("an interrupted later removal reports earlier completed images and never retries by ID", () => {
	fixture((docker, options) => {
		let refs = 0, removals = 0;
		docker.beforeCall = args => { if (args[1] === "rm" && ++removals === 2) throw new Error("fixture interruption"); };
		try { cleanupBuildImages({ ...options, apply: true }, { run: docker.run, newReference: () => `learnharness-build-cleanup/${(++refs).toString(16).padStart(32, "0")}:temporary` }); assert.fail("must stop"); }
		catch (error) {
			assert.ok(error instanceof CleanupError); assert.ok(error.report); assert.deepEqual(error.report.removed, [ids.leaf]);
			assert.equal(error.report.temporaryReference?.imageId, ids.parent);
		}
		assert.ok(!docker.images.has(ids.leaf) && docker.images.has(ids.parent));
		assert.equal(removals, 2); assert.ok(docker.calls.every(args => args[1] !== "rm" || !args.some(value => value.startsWith("sha256:"))));
	});
});

test("evidence comes from the exact designated logs without copying them into the report", () => {
	fixture((docker, options, logfile) => {
		const report = cleanupBuildImages(options, { run: docker.run });
		const digest = createHash("sha256").update(readFileSync(logfile)).digest("hex");
		assert.ok(report.planned.every((item: { evidence: { logSha256: string }[] }) => item.evidence.every(proof => proof.logSha256 === digest)));
		assert.doesNotMatch(JSON.stringify(report), /fixture compiler output|npm run build|build\.log/);
	});
});

test("CLI subprocess reports Docker failure without echoing private stderr or contacting a real daemon", { skip: process.platform === "win32" }, () => {
	fixture((_docker, options, logfile) => {
		const directory = path.dirname(logfile), marker = path.join(directory, "called.json");
		writeFileSync(path.join(directory, "docker"), `#!${process.execPath}\nimport { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(marker)}, JSON.stringify(process.argv.slice(2)));\nprocess.stderr.write('PRIVATE_FIXTURE_TOKEN=never-print-this');\nprocess.exit(9);\n`, { mode: 0o700 });
		const result = spawnSync(process.execPath, [path.resolve(import.meta.dirname, "../scripts/cleanup-build-images.mjs"), "--log", logfile, "--candidate", ids.leaf, "--protect", ids.active], { encoding: "utf8", env: { PATH: directory + path.delimiter + path.dirname(process.execPath), NODE_ENV: "test" }, timeout: 5000 });
		assert.equal(result.status, 1); assert.equal(result.stdout, "");
		assert.deepEqual(JSON.parse(result.stderr), { ok: false, error: "DOCKER_COMMAND_FAILED" });
		assert.doesNotMatch(result.stderr, /PRIVATE_FIXTURE_TOKEN|never-print-this/);
		assert.deepEqual(JSON.parse(readFileSync(marker, "utf8")), ["image", "ls", "--all", "--quiet", "--no-trunc"]);
	});
});
