import { createHash } from "node:crypto";
import { Type } from "typebox";
import { Value } from "typebox/value";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { PlanTree } from "../../core/contracts.ts";
import type { ChatStore } from "../../core/ports.ts";
import { invalidInputResult, toToolResult } from "../tool-execute.ts";
import { healEncodedArguments } from "../../core/argument-heal.ts";

export const STUDY_CHECKPOINT_TOOL = "study_checkpoint";

/** Additive teacher instruction, used only when its tool is available. A
 * checkpoint is an editorial boundary, never a claim of retained mastery. */
export const STUDY_CHECKPOINT_INSTRUCTIONS = `Practical-sheet checkpoints
When a meaningful activity for a plan node has finished and the learner's responses have been discussed, you may propose a practical-sheet checkpoint with study_checkpoint. Use the exact nodeId from the live plan. Do not call it merely because a node was visited, immediately after plan_init, or while a question still awaits an answer. The tool records a proposal that is processed only after this turn is saved; it does not itself confirm completion, generate a sheet, change the plan, or establish mastery. Describe the result as pending and do not promise a sheet before generation has succeeded. Source evidence and any required confirmation are checked by the application.`;

export interface StudyCheckpointToolContext {
	chatId: string;
	chatStore: Pick<ChatStore, "getChat">;
}

export interface StudyCheckpointAcknowledgment {
	schemaVersion: 1;
	tool: typeof STUDY_CHECKPOINT_TOOL;
	status: "pending";
	nodeId: string;
	/** Bound at execute time; plan.version is not a reliable rewrite identity. */
	planFingerprint: string;
}

/** Saved server acknowledgment only; a prose claim or arbitrary result is
 * never an intent. Callers also bind its native occurrence and live plan. */
export function readStudyCheckpointAcknowledgment(value: unknown, nodeId: string): StudyCheckpointAcknowledgment | null {
	if (!value || typeof value !== "object" || Array.isArray(value)) return null;
	const item = value as Record<string, unknown>;
	if (Object.keys(item).some(key => !["schemaVersion", "tool", "status", "nodeId", "planFingerprint"].includes(key))) return null;
	return item.schemaVersion === 1 && item.tool === STUDY_CHECKPOINT_TOOL && item.status === "pending" && item.nodeId === nodeId &&
		typeof item.planFingerprint === "string" && /^[a-f0-9]{64}$/.test(item.planFingerprint)
		? item as unknown as StudyCheckpointAcknowledgment : null;
}

/** The node and its adjacent edges, independent of array ordering/version. */
export function studyCheckpointPlanFingerprint(tree: PlanTree | undefined, nodeId: string): string | null {
	if (!tree || !Array.isArray(tree.nodes) || !Array.isArray(tree.edges) || tree.nodes.length > 1_000 || tree.edges.length > 5_000 ||
		tree.nodes.some(node => !node || typeof node.id !== "string" || typeof node.title !== "string" || (node.summary !== undefined && typeof node.summary !== "string")) ||
		tree.edges.some(edge => !edge || typeof edge.from !== "string" || typeof edge.to !== "string")) return null;
	const node = tree?.nodes.find(candidate => candidate.id === nodeId);
	if (!node) return null;
	const edges = tree.edges.filter(edge => edge.from === nodeId || edge.to === nodeId)
		.map(edge => ({ from: edge.from, to: edge.to }))
		.sort((left, right) => left.from < right.from ? -1 : left.from > right.from ? 1 : left.to < right.to ? -1 : left.to > right.to ? 1 : 0);
	return createHash("sha256").update(JSON.stringify({
		node: { id: node.id, title: node.title, ...(node.summary !== undefined ? { summary: node.summary } : {}) },
		edges,
	})).digest("hex");
}

export const studyCheckpointInputSchema = Type.Object({
	nodeId: Type.String({ minLength: 1, maxLength: 240, description: "The exact nodeId from this session's current plan map." }),
}, { additionalProperties: false });

/** Mirrors the registered argument-preparation boundary for saved raw calls. */
export function studyCheckpointNodeId(raw: unknown): string | null {
	const input = healEncodedArguments(raw, studyCheckpointInputSchema);
	return Value.Check(studyCheckpointInputSchema, input) ? input.nodeId : null;
}

/** Pure intent: only reads the current session. The durable native result is
 * consumed later, after turn persistence, by the study coordinator. */
export function studyCheckpointToolFor(context: StudyCheckpointToolContext): AgentTool<typeof studyCheckpointInputSchema> {
	return {
		name: STUDY_CHECKPOINT_TOOL,
		label: STUDY_CHECKPOINT_TOOL,
		description: "Propose a practical-sheet checkpoint for one current plan node. Returns a pending acknowledgment; the application checks the saved evidence after this turn is persisted. Does not change the plan, confirm mastery, or call a model.",
		parameters: studyCheckpointInputSchema,
		executionMode: "sequential",
		execute: async (_toolCallId, input) => {
			const record = context.chatStore.getChat(context.chatId);
			const nodeId = input?.nodeId;
			const fingerprint = typeof nodeId === "string" && nodeId.length <= 240 && !/[\x00-\x1f\x7f]/.test(nodeId)
				? studyCheckpointPlanFingerprint(record?.tree, nodeId) : null;
			if (!record || record.kind === "practice" || !fingerprint) {
				return invalidInputResult(STUDY_CHECKPOINT_TOOL, ["Choose an exact nodeId from this teaching session's live plan map; a checkpoint requires an existing plan node."]);
			}
			const acknowledgment: StudyCheckpointAcknowledgment = {
				schemaVersion: 1, tool: STUDY_CHECKPOINT_TOOL, status: "pending", nodeId, planFingerprint: fingerprint,
			};
			return toToolResult({
				text: JSON.stringify({ status: acknowledgment.status, nodeId }),
				details: acknowledgment,
			});
		},
	};
}
