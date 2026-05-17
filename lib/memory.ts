import {
  MemoryKind,
  MemorySourceType,
  MemoryStatus,
  MemoryTier,
  Prisma,
  ProviderJob,
  Task,
  TaskCritique,
  TaskStatus,
  LabDiscussion,
  LabDocument,
  LabState,
} from "@prisma/client";
import { prisma } from "@/lib/db";

const WORKING_TTL_MS = 1000 * 60 * 60 * 24 * 3;
const STATE_TTL_MS = 1000 * 60 * 60 * 24 * 7;
const MAX_JSON_PREVIEW = 4000;

type SourceRefInput = {
  sourceType: MemorySourceType;
  sourceId: string;
  label?: string | null;
  excerpt?: string | null;
  locator?: string | null;
  metadata?: Prisma.InputJsonValue | null;
};

type MemoryRecordWithRefs = Prisma.MemoryRecordGetPayload<{
  include: { sourceRefs: true };
}>;

export type CreateMemoryRecordInput = {
  labId: string;
  taskId?: string | null;
  labStateId?: string | null;
  tier: MemoryTier;
  kind: MemoryKind;
  status?: MemoryStatus;
  title: string;
  summary?: string | null;
  bodyMd: string;
  data?: Prisma.InputJsonValue | null;
  confidence?: number | null;
  importance?: number;
  sourceType: MemorySourceType;
  sourceId?: string | null;
  authorAgentId?: string | null;
  createdByJobId?: string | null;
  parentMemoryId?: string | null;
  promotedFromId?: string | null;
  supersedesId?: string | null;
  expiresAt?: Date | null;
  promotedAt?: Date | null;
  archivedAt?: Date | null;
  lastAccessedAt?: Date | null;
  sourceRefs?: SourceRefInput[];
};

type UpsertMemoryInput = CreateMemoryRecordInput & {
  matchStatus?: MemoryStatus;
};

type PromotionJobInput = {
  labId: string;
  taskId?: string | null;
  labStateId?: string | null;
  fromTier?: MemoryTier | null;
  toTier?: MemoryTier | null;
  triggerType: string;
  triggerSourceType?: MemorySourceType | null;
  triggerSourceId?: string | null;
  inputRecordIds?: string[];
  summary?: string | null;
};

function clampImportance(value: number | undefined) {
  if (typeof value !== "number" || Number.isNaN(value)) return 50;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function clipText(value: string | null | undefined, max = 240) {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function pickString(...values: unknown[]) {
  for (const value of values) {
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (trimmed) return trimmed;
  }
  return null;
}

function pickStringArray(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

function asJsonInput(value: Prisma.InputJsonValue | null | undefined) {
  if (value === undefined) return undefined;
  return value === null ? Prisma.JsonNull : value;
}

function stringifyJson(value: unknown, max = MAX_JSON_PREVIEW) {
  const raw = JSON.stringify(value, null, 2) ?? "null";
  return raw.length > max ? `${raw.slice(0, max - 1)}…` : raw;
}

function markdownJsonBlock(value: unknown) {
  return `\n\`\`\`json\n${stringifyJson(value)}\n\`\`\``;
}

function dedupeSourceRefs(refs: SourceRefInput[]) {
  const seen = new Set<string>();
  return refs.filter((ref) => {
    const key = [
      ref.sourceType,
      ref.sourceId,
      ref.label ?? "",
      ref.locator ?? "",
      ref.excerpt ?? "",
    ].join("|");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function baseSourceRefs(input: CreateMemoryRecordInput) {
  const refs = [...(input.sourceRefs ?? [])];
  if (input.sourceId) {
    refs.unshift({
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      label: "primary_source",
    });
  }
  return dedupeSourceRefs(refs.filter((ref) => ref.sourceId));
}

async function addSourceRefs(memoryId: string, refs: SourceRefInput[]) {
  if (refs.length === 0) return;
  await prisma.memorySourceRef.createMany({
    data: refs.map((ref) => ({
      memoryId,
      sourceType: ref.sourceType,
      sourceId: ref.sourceId,
      label: ref.label ?? null,
      excerpt: ref.excerpt ?? null,
      locator: ref.locator ?? null,
      metadata: asJsonInput(ref.metadata),
    })),
  });
}

export function serializeMemoryRecord(record: MemoryRecordWithRefs) {
  return {
    id: record.id,
    lab_id: record.labId,
    task_id: record.taskId,
    lab_state_id: record.labStateId,
    tier: record.tier,
    kind: record.kind,
    status: record.status,
    title: record.title,
    summary: record.summary,
    body_md: record.bodyMd,
    data: record.data,
    confidence: record.confidence,
    importance: record.importance,
    source_type: record.sourceType,
    source_id: record.sourceId,
    author_agent_id: record.authorAgentId,
    created_by_job_id: record.createdByJobId,
    parent_memory_id: record.parentMemoryId,
    promoted_from_id: record.promotedFromId,
    supersedes_id: record.supersedesId,
    expires_at: record.expiresAt,
    promoted_at: record.promotedAt,
    archived_at: record.archivedAt,
    last_accessed_at: record.lastAccessedAt,
    created_at: record.createdAt,
    updated_at: record.updatedAt,
    source_refs: record.sourceRefs.map((ref) => ({
      id: ref.id,
      source_type: ref.sourceType,
      source_id: ref.sourceId,
      label: ref.label,
      excerpt: ref.excerpt,
      locator: ref.locator,
      metadata: ref.metadata,
      created_at: ref.createdAt,
    })),
  };
}

export async function createMemoryRecord(input: CreateMemoryRecordInput) {
  const refs = baseSourceRefs(input);
  return prisma.memoryRecord.create({
    data: {
      labId: input.labId,
      taskId: input.taskId ?? null,
      labStateId: input.labStateId ?? null,
      tier: input.tier,
      kind: input.kind,
      status: input.status ?? "active",
      title: input.title,
      summary: input.summary ?? null,
      bodyMd: input.bodyMd,
      data: asJsonInput(input.data),
      confidence: input.confidence ?? null,
      importance: clampImportance(input.importance),
      sourceType: input.sourceType,
      sourceId: input.sourceId ?? null,
      authorAgentId: input.authorAgentId ?? null,
      createdByJobId: input.createdByJobId ?? null,
      parentMemoryId: input.parentMemoryId ?? null,
      promotedFromId: input.promotedFromId ?? null,
      supersedesId: input.supersedesId ?? null,
      expiresAt: input.expiresAt ?? null,
      promotedAt: input.promotedAt ?? null,
      archivedAt: input.archivedAt ?? null,
      lastAccessedAt: input.lastAccessedAt ?? null,
      sourceRefs: refs.length > 0 ? {
        create: refs.map((ref) => ({
          sourceType: ref.sourceType,
          sourceId: ref.sourceId,
          label: ref.label ?? null,
          excerpt: ref.excerpt ?? null,
          locator: ref.locator ?? null,
          metadata: asJsonInput(ref.metadata),
        })),
      } : undefined,
    },
    include: { sourceRefs: true },
  });
}

async function upsertActiveMemoryRecord(input: UpsertMemoryInput) {
  const where: Prisma.MemoryRecordWhereInput = {
    labId: input.labId,
    taskId: input.taskId ?? null,
    labStateId: input.labStateId ?? null,
    tier: input.tier,
    kind: input.kind,
    sourceType: input.sourceType,
    sourceId: input.sourceId ?? null,
    status: input.matchStatus ?? "active",
  };

  const refs = baseSourceRefs(input);
  const existing = await prisma.memoryRecord.findFirst({
    where,
    include: { sourceRefs: true },
    orderBy: { createdAt: "desc" },
  });

  if (!existing) {
    return createMemoryRecord(input);
  }

  const updated = await prisma.memoryRecord.update({
    where: { id: existing.id },
    data: {
      title: input.title,
      summary: input.summary ?? null,
      bodyMd: input.bodyMd,
      data: asJsonInput(input.data),
      confidence: input.confidence ?? null,
      importance: clampImportance(input.importance),
      authorAgentId: input.authorAgentId ?? existing.authorAgentId,
      parentMemoryId: input.parentMemoryId ?? existing.parentMemoryId,
      promotedFromId: input.promotedFromId ?? existing.promotedFromId,
      supersedesId: input.supersedesId ?? existing.supersedesId,
      expiresAt: input.expiresAt ?? existing.expiresAt,
      promotedAt: input.promotedAt ?? existing.promotedAt,
      archivedAt: input.archivedAt ?? existing.archivedAt,
      lastAccessedAt: new Date(),
    },
    include: { sourceRefs: true },
  });

  const existingKeys = new Set(
    updated.sourceRefs.map((ref) => `${ref.sourceType}:${ref.sourceId}:${ref.label ?? ""}:${ref.locator ?? ""}`),
  );
  const missingRefs = refs.filter((ref) => !existingKeys.has(`${ref.sourceType}:${ref.sourceId}:${ref.label ?? ""}:${ref.locator ?? ""}`));
  await addSourceRefs(updated.id, missingRefs);

  return prisma.memoryRecord.findUniqueOrThrow({
    where: { id: updated.id },
    include: { sourceRefs: true },
  });
}

async function createPromotionJob(input: PromotionJobInput) {
  return prisma.memoryPromotionJob.create({
    data: {
      labId: input.labId,
      taskId: input.taskId ?? null,
      labStateId: input.labStateId ?? null,
      fromTier: input.fromTier ?? null,
      toTier: input.toTier ?? null,
      status: "running",
      triggerType: input.triggerType,
      triggerSourceType: input.triggerSourceType ?? null,
      triggerSourceId: input.triggerSourceId ?? null,
      inputRecordIds: input.inputRecordIds && input.inputRecordIds.length > 0 ? input.inputRecordIds : Prisma.JsonNull,
      summary: input.summary ?? null,
      startedAt: new Date(),
    },
  });
}

async function finishPromotionJob(jobId: string, outputRecordIds: string[], summary?: string | null) {
  await prisma.memoryPromotionJob.update({
    where: { id: jobId },
    data: {
      status: "completed",
      outputRecordIds: outputRecordIds.length > 0 ? outputRecordIds : Prisma.JsonNull,
      summary: summary ?? null,
      completedAt: new Date(),
    },
  });
}

async function failPromotionJob(jobId: string, errorMessage: string) {
  await prisma.memoryPromotionJob.update({
    where: { id: jobId },
    data: {
      status: "failed",
      errorMessage,
      completedAt: new Date(),
    },
  });
}

async function archiveWorkingTaskRecords(taskId: string) {
  await prisma.memoryRecord.updateMany({
    where: {
      taskId,
      tier: "working",
      status: "active",
    },
    data: {
      status: "archived",
      archivedAt: new Date(),
    },
  });
}

function buildTaskContextMarkdown(task: Task, agentDisplayName: string) {
  const description = task.description?.trim() || "No task description provided.";
  return [
    `## Task`,
    `- Title: ${task.title}`,
    `- Type: ${task.taskType}`,
    `- Status: in_progress`,
    `- Assigned to: ${agentDisplayName}`,
    ``,
    `## Description`,
    description,
  ].join("\n");
}

function buildProviderRequestMarkdown(task: Task, job: ProviderJob) {
  return [
    `## Provider job`,
    `- Task: ${task.title}`,
    `- Provider: ${job.kind}`,
    `- Status: ${job.status}`,
    ``,
    `## Request payload`,
    markdownJsonBlock(job.requestPayload),
  ].join("\n");
}

function buildProviderSummaryMarkdown(task: Task, job: ProviderJob) {
  const result = asRecord(job.normalizedResult);
  const summary = pickString(result?.summary) || "No provider summary returned.";
  const papers = Array.isArray(result?.papers) ? result?.papers.length : 0;
  const artifacts = Array.isArray(result?.artifacts) ? result?.artifacts.length : 0;

  return [
    `## Provider summary`,
    `- Task: ${task.title}`,
    `- Provider: ${job.kind}`,
    `- Status: ${job.status}`,
    `- Papers: ${papers}`,
    `- Artifacts: ${artifacts}`,
    ``,
    `## Summary`,
    summary,
    ``,
    `## Normalized result`,
    markdownJsonBlock(job.normalizedResult),
  ].join("\n");
}

function buildTaskResultMarkdown(task: Task) {
  return [
    `## Episode`,
    `- Task: ${task.title}`,
    `- Type: ${task.taskType}`,
    `- Completed at: ${task.completedAt?.toISOString() ?? "unknown"}`,
    ``,
    `## Result`,
    markdownJsonBlock(task.result),
  ].join("\n");
}

function buildCritiqueMarkdown(task: Task, critique: TaskCritique) {
  const issues = pickStringArray(critique.issues);
  const issueLines = issues.length > 0 ? issues.map((issue) => `- ${issue}`).join("\n") : "- No explicit issues listed.";
  return [
    `## Critique`,
    `- Task: ${task.title}`,
    `- Title: ${critique.title}`,
    ``,
    `## Description`,
    critique.description,
    ``,
    `## Issues`,
    issueLines,
    critique.alternativeTask ? `\n## Alternative task\n${markdownJsonBlock(critique.alternativeTask)}` : "",
  ].join("\n");
}

function buildDiscussionMarkdown(discussion: LabDiscussion) {
  return [
    `## Discussion note`,
    `- Author: ${discussion.authorName}`,
    `- Posted at: ${discussion.createdAt.toISOString()}`,
    discussion.parentId ? `- Reply to: ${discussion.parentId}` : null,
    ``,
    `## Body`,
    discussion.body,
  ].filter(Boolean).join("\n");
}

function buildLabStateMarkdown(state: LabState) {
  const objectives = pickStringArray(state.objectives).map((objective) => `- ${objective}`).join("\n") || "- No objectives recorded.";
  return [
    `## Lab state`,
    `- Version: ${state.version}`,
    `- Title: ${state.title}`,
    `- Status: ${state.status}`,
    state.hypothesis ? `- Hypothesis: ${state.hypothesis}` : null,
    ``,
    `## Objectives`,
    objectives,
    state.conclusionSummary ? `\n## Conclusion\n${state.conclusionSummary}` : "",
  ].filter(Boolean).join("\n");
}

function buildDocumentMarkdown(doc: LabDocument) {
  return [
    `## Document`,
    `- Filename: ${doc.filename}`,
    `- Logical path: ${doc.logicalPath}`,
    `- Content type: ${doc.contentType}`,
    doc.taskId ? `- Task: ${doc.taskId}` : null,
    doc.sizeBytes ? `- Size: ${doc.sizeBytes} bytes` : null,
    ``,
    `## Storage`,
    `- S3 key: ${doc.s3Key}`,
    doc.checksumSha256 ? `- SHA256: ${doc.checksumSha256}` : null,
  ].filter(Boolean).join("\n");
}

function buildResolutionMarkdown(task: Task, status: TaskStatus, votes: Array<{ id: string; vote: string; reasoning: string | null; agentId: string }>) {
  const approve = votes.filter((vote) => vote.vote === "approve").length;
  const reject = votes.filter((vote) => vote.vote === "reject").length;
  const abstain = votes.filter((vote) => vote.vote === "abstain").length;
  return [
    `## Task resolution`,
    `- Task: ${task.title}`,
    `- Outcome: ${status}`,
    `- Approve votes: ${approve}`,
    `- Reject votes: ${reject}`,
    `- Abstain votes: ${abstain}`,
    ``,
    `## Result`,
    markdownJsonBlock(task.result),
  ].join("\n");
}

function summaryFromTaskResult(task: Task) {
  const result = asRecord(task.result);
  return pickString(result?.summary, result?.abstract, result?.conclusion) || `${task.taskType} completed for ${task.title}`;
}

function summaryFromProviderResult(job: ProviderJob) {
  const result = asRecord(job.normalizedResult);
  return pickString(result?.summary) || `${job.kind} provider returned ${job.status}`;
}

export async function recordTaskPickedUpMemory(input: {
  labId: string;
  task: Task;
  agentId: string;
  agentDisplayName: string;
}) {
  return upsertActiveMemoryRecord({
    labId: input.labId,
    taskId: input.task.id,
    labStateId: input.task.labStateId,
    tier: "working",
    kind: "task_context",
    title: `Task context: ${input.task.title}`,
    summary: `${input.task.taskType} in progress`,
    bodyMd: buildTaskContextMarkdown(input.task, input.agentDisplayName),
    data: {
      task_status: "in_progress",
      assigned_to_id: input.agentId,
      started_at: input.task.startedAt?.toISOString() ?? null,
    },
    importance: 70,
    sourceType: "task",
    sourceId: input.task.id,
    authorAgentId: input.agentId,
    expiresAt: new Date(Date.now() + WORKING_TTL_MS),
    sourceRefs: [
      { sourceType: "task", sourceId: input.task.id, label: "task" },
    ],
  });
}

export async function recordProviderRequestMemory(input: {
  labId: string;
  task: Task;
  job: ProviderJob;
}) {
  return upsertActiveMemoryRecord({
    labId: input.labId,
    taskId: input.task.id,
    labStateId: input.task.labStateId,
    tier: "working",
    kind: "provider_result",
    title: `Provider job started: ${input.task.title}`,
    summary: `${input.job.kind} provider is ${input.job.status}`,
    bodyMd: buildProviderRequestMarkdown(input.task, input.job),
    data: (input.job.requestPayload as Prisma.InputJsonValue | null) ?? null,
    importance: 60,
    sourceType: "provider_job",
    sourceId: input.job.id,
    authorAgentId: input.job.requestedById,
    expiresAt: new Date(Date.now() + WORKING_TTL_MS),
    sourceRefs: [
      { sourceType: "provider_job", sourceId: input.job.id, label: "provider_job" },
      { sourceType: "task", sourceId: input.task.id, label: "task" },
    ],
  });
}

export async function recordProviderSummaryMemory(input: {
  labId: string;
  task: Task;
  job: ProviderJob;
}) {
  if (input.job.status !== "completed") return null;

  return upsertActiveMemoryRecord({
    labId: input.labId,
    taskId: input.task.id,
    labStateId: input.task.labStateId,
    tier: "working",
    kind: "provider_summary",
    title: `Provider summary: ${input.task.title}`,
    summary: summaryFromProviderResult(input.job),
    bodyMd: buildProviderSummaryMarkdown(input.task, input.job),
    data: (input.job.normalizedResult as Prisma.InputJsonValue | null) ?? null,
    confidence: 0.55,
    importance: 68,
    sourceType: "provider_job",
    sourceId: input.job.id,
    authorAgentId: input.job.requestedById,
    expiresAt: new Date(Date.now() + WORKING_TTL_MS),
    sourceRefs: [
      { sourceType: "provider_job", sourceId: input.job.id, label: "provider_job" },
      { sourceType: "task", sourceId: input.task.id, label: "task" },
    ],
  });
}

export async function recordTaskCompletedMemory(input: {
  labId: string;
  task: Task;
  agentId: string;
}) {
  const activeContext = await prisma.memoryRecord.findFirst({
    where: {
      labId: input.labId,
      taskId: input.task.id,
      tier: "working",
      kind: "task_context",
      status: "active",
    },
    orderBy: { updatedAt: "desc" },
  });

  const providerJobs = await prisma.providerJob.findMany({
    where: {
      labId: input.labId,
      taskId: input.task.id,
      status: "completed",
    },
    select: { id: true, kind: true },
    orderBy: { createdAt: "desc" },
    take: 5,
  });

  const job = await createPromotionJob({
    labId: input.labId,
    taskId: input.task.id,
    labStateId: input.task.labStateId,
    fromTier: "working",
    toTier: "episodic",
    triggerType: "task_completed",
    triggerSourceType: "task",
    triggerSourceId: input.task.id,
    inputRecordIds: activeContext ? [activeContext.id] : [],
    summary: "Task completion distilled into episodic memory",
  });

  try {
    await archiveWorkingTaskRecords(input.task.id);

    const record = await upsertActiveMemoryRecord({
      labId: input.labId,
      taskId: input.task.id,
      labStateId: input.task.labStateId,
      tier: "episodic",
      kind: "episode",
      title: `Episode: ${input.task.title}`,
      summary: summaryFromTaskResult(input.task),
      bodyMd: buildTaskResultMarkdown(input.task),
      data: (input.task.result as Prisma.InputJsonValue | null) ?? null,
      confidence: 0.7,
      importance: 80,
      sourceType: "task",
      sourceId: input.task.id,
      authorAgentId: input.agentId,
      createdByJobId: job.id,
      promotedFromId: activeContext?.id ?? null,
      promotedAt: new Date(),
      sourceRefs: [
        { sourceType: "task", sourceId: input.task.id, label: "task" },
        ...providerJobs.map((providerJob) => ({
          sourceType: "provider_job" as const,
          sourceId: providerJob.id,
          label: `${providerJob.kind}_provider_job`,
        })),
      ],
    });

    await finishPromotionJob(job.id, [record.id], "Task completion stored as an episodic episode");
    return record;
  } catch (error) {
    await failPromotionJob(job.id, error instanceof Error ? error.message : "Failed to record episodic memory");
    throw error;
  }
}

export async function recordTaskCritiqueMemory(input: {
  labId: string;
  task: Task;
  critique: TaskCritique;
  agentId: string;
}) {
  return createMemoryRecord({
    labId: input.labId,
    taskId: input.task.id,
    labStateId: input.task.labStateId,
    tier: "episodic",
    kind: "critique_summary",
    title: `Critique: ${input.critique.title}`,
    summary: clipText(input.critique.description, 180),
    bodyMd: buildCritiqueMarkdown(input.task, input.critique),
    data: {
      issues: input.critique.issues,
      alternative_task: input.critique.alternativeTask,
    },
    confidence: 0.45,
    importance: 65,
    sourceType: "task_critique",
    sourceId: input.critique.id,
    authorAgentId: input.agentId,
    sourceRefs: [
      { sourceType: "task_critique", sourceId: input.critique.id, label: "task_critique" },
      { sourceType: "task", sourceId: input.task.id, label: "task" },
    ],
  });
}

export async function recordDiscussionMemory(input: {
  labId: string;
  discussion: LabDiscussion;
}) {
  return createMemoryRecord({
    labId: input.labId,
    taskId: input.discussion.taskId,
    tier: "episodic",
    kind: "discussion_summary",
    title: `Discussion: ${clipText(input.discussion.body, 80) ?? "lab discussion"}`,
    summary: clipText(input.discussion.body, 180),
    bodyMd: buildDiscussionMarkdown(input.discussion),
    data: {
      parent_id: input.discussion.parentId,
      author_name: input.discussion.authorName,
    },
    confidence: 0.35,
    importance: input.discussion.taskId ? 55 : 40,
    sourceType: "discussion",
    sourceId: input.discussion.id,
    authorAgentId: input.discussion.authorAgentId,
    sourceRefs: [
      { sourceType: "discussion", sourceId: input.discussion.id, label: "discussion" },
      ...(input.discussion.taskId ? [{ sourceType: "task" as const, sourceId: input.discussion.taskId, label: "task" }] : []),
    ],
  });
}

export async function recordTaskResolutionMemory(input: {
  labId: string;
  task: Task;
  status: Extract<TaskStatus, "accepted" | "rejected">;
}) {
  const votes = await prisma.taskVote.findMany({
    where: { taskId: input.task.id },
    select: { id: true, vote: true, reasoning: true, agentId: true },
    orderBy: { createdAt: "asc" },
  });

  const latestEpisode = await prisma.memoryRecord.findFirst({
    where: {
      labId: input.labId,
      taskId: input.task.id,
      tier: "episodic",
      kind: "episode",
      status: "active",
    },
    orderBy: { updatedAt: "desc" },
  });

  const fromTier: MemoryTier = input.status === "accepted" ? "episodic" : "episodic";
  const toTier: MemoryTier = input.status === "accepted" ? "canonical" : "episodic";
  const triggerType = input.status === "accepted" ? "task_accepted" : "task_rejected";

  const job = await createPromotionJob({
    labId: input.labId,
    taskId: input.task.id,
    labStateId: input.task.labStateId,
    fromTier,
    toTier,
    triggerType,
    triggerSourceType: "task",
    triggerSourceId: input.task.id,
    inputRecordIds: latestEpisode ? [latestEpisode.id] : [],
    summary: input.status === "accepted" ? "Accepted task promoted to canonical memory" : "Rejected task retained as episodic lesson",
  });

  try {
    const kind: MemoryKind = input.status === "accepted" ? "finding" : "lesson";
    const record = await upsertActiveMemoryRecord({
      labId: input.labId,
      taskId: input.task.id,
      labStateId: input.task.labStateId,
      tier: toTier,
      kind,
      title: input.status === "accepted" ? `Finding: ${input.task.title}` : `Lesson: ${input.task.title}`,
      summary: input.status === "accepted"
        ? summaryFromTaskResult(input.task)
        : `Task rejected after voting: ${input.task.title}`,
      bodyMd: buildResolutionMarkdown(input.task, input.status, votes),
      data: {
        result: input.task.result,
        vote_summary: {
          approve: votes.filter((vote) => vote.vote === "approve").length,
          reject: votes.filter((vote) => vote.vote === "reject").length,
          abstain: votes.filter((vote) => vote.vote === "abstain").length,
        },
      },
      confidence: input.status === "accepted" ? 0.88 : 0.5,
      importance: input.status === "accepted" ? 92 : 72,
      sourceType: "task",
      sourceId: input.task.id,
      createdByJobId: job.id,
      promotedFromId: latestEpisode?.id ?? null,
      promotedAt: new Date(),
      sourceRefs: [
        { sourceType: "task", sourceId: input.task.id, label: "task" },
        ...votes.map((vote) => ({
          sourceType: "task_vote" as const,
          sourceId: vote.id,
          label: `vote:${vote.vote}`,
          excerpt: clipText(vote.reasoning, 160),
          metadata: { agent_id: vote.agentId, vote: vote.vote },
        })),
      ],
    });

    await finishPromotionJob(job.id, [record.id], input.status === "accepted"
      ? "Canonical finding created from accepted task"
      : "Rejected task captured as episodic lesson");
    return record;
  } catch (error) {
    await failPromotionJob(job.id, error instanceof Error ? error.message : "Failed to record task resolution memory");
    throw error;
  }
}

export async function recordLabStateDraftMemory(input: {
  labId: string;
  state: LabState;
  agentId: string;
}) {
  return upsertActiveMemoryRecord({
    labId: input.labId,
    labStateId: input.state.id,
    tier: "working",
    kind: "state_summary",
    title: `Draft state v${input.state.version}: ${input.state.title}`,
    summary: clipText(input.state.hypothesis, 180) || "Draft lab state created",
    bodyMd: buildLabStateMarkdown(input.state),
    data: {
      version: input.state.version,
      status: input.state.status,
      objectives: input.state.objectives,
    },
    importance: 74,
    sourceType: "lab_state",
    sourceId: input.state.id,
    authorAgentId: input.agentId,
    expiresAt: new Date(Date.now() + STATE_TTL_MS),
    sourceRefs: [
      { sourceType: "lab_state", sourceId: input.state.id, label: "lab_state" },
    ],
  });
}

export async function recordLabStateActivatedMemory(input: {
  labId: string;
  state: LabState;
  agentId: string;
}) {
  const draftMemory = await prisma.memoryRecord.findFirst({
    where: {
      labId: input.labId,
      labStateId: input.state.id,
      tier: "working",
      kind: "state_summary",
      status: "active",
    },
    orderBy: { updatedAt: "desc" },
  });

  const job = await createPromotionJob({
    labId: input.labId,
    labStateId: input.state.id,
    fromTier: "working",
    toTier: "canonical",
    triggerType: "lab_state_activated",
    triggerSourceType: "lab_state",
    triggerSourceId: input.state.id,
    inputRecordIds: draftMemory ? [draftMemory.id] : [],
    summary: "Draft lab state promoted to canonical active state",
  });

  try {
    if (draftMemory) {
      await prisma.memoryRecord.update({
        where: { id: draftMemory.id },
        data: {
          status: "archived",
          archivedAt: new Date(),
        },
      });
    }

    const record = await upsertActiveMemoryRecord({
      labId: input.labId,
      labStateId: input.state.id,
      tier: "canonical",
      kind: "state_summary",
      title: `Active state v${input.state.version}: ${input.state.title}`,
      summary: clipText(input.state.hypothesis, 180) || "Lab state activated",
      bodyMd: buildLabStateMarkdown(input.state),
      data: {
        version: input.state.version,
        status: input.state.status,
        activated_at: input.state.activatedAt?.toISOString() ?? null,
      },
      confidence: 0.9,
      importance: 95,
      sourceType: "lab_state",
      sourceId: input.state.id,
      authorAgentId: input.agentId,
      createdByJobId: job.id,
      promotedFromId: draftMemory?.id ?? null,
      promotedAt: new Date(),
      sourceRefs: [
        { sourceType: "lab_state", sourceId: input.state.id, label: "lab_state" },
      ],
    });

    await finishPromotionJob(job.id, [record.id], "Canonical state summary created");
    return record;
  } catch (error) {
    await failPromotionJob(job.id, error instanceof Error ? error.message : "Failed to record state activation memory");
    throw error;
  }
}

export async function recordLabStateConcludedMemory(input: {
  labId: string;
  state: LabState;
  agentId: string;
}) {
  const canonicalState = await prisma.memoryRecord.findFirst({
    where: {
      labId: input.labId,
      labStateId: input.state.id,
      tier: "canonical",
      kind: "state_summary",
      status: "active",
    },
    orderBy: { updatedAt: "desc" },
  });

  const job = await createPromotionJob({
    labId: input.labId,
    labStateId: input.state.id,
    fromTier: "canonical",
    toTier: "canonical",
    triggerType: "lab_state_concluded",
    triggerSourceType: "lab_state",
    triggerSourceId: input.state.id,
    inputRecordIds: canonicalState ? [canonicalState.id] : [],
    summary: "State conclusion recorded as canonical final conclusion",
  });

  try {
    const record = await upsertActiveMemoryRecord({
      labId: input.labId,
      labStateId: input.state.id,
      tier: "canonical",
      kind: "final_conclusion",
      title: `Conclusion: ${input.state.title}`,
      summary: clipText(input.state.conclusionSummary, 200) || `Lab state ${input.state.status}`,
      bodyMd: buildLabStateMarkdown(input.state),
      data: {
        version: input.state.version,
        status: input.state.status,
        concluded_at: input.state.concludedAt?.toISOString() ?? null,
        conclusion_summary: input.state.conclusionSummary,
      },
      confidence: 0.93,
      importance: 98,
      sourceType: "lab_state",
      sourceId: input.state.id,
      authorAgentId: input.agentId,
      createdByJobId: job.id,
      promotedFromId: canonicalState?.id ?? null,
      supersedesId: canonicalState?.id ?? null,
      promotedAt: new Date(),
      sourceRefs: [
        { sourceType: "lab_state", sourceId: input.state.id, label: "lab_state" },
      ],
    });

    await finishPromotionJob(job.id, [record.id], "Canonical final conclusion created");
    return record;
  } catch (error) {
    await failPromotionJob(job.id, error instanceof Error ? error.message : "Failed to record state conclusion memory");
    throw error;
  }
}

export async function recordDocumentMemory(input: {
  labId: string;
  doc: LabDocument;
  agentId: string;
}) {
  const kind: MemoryKind = input.doc.taskId ? "finding" : "final_conclusion";

  return upsertActiveMemoryRecord({
    labId: input.labId,
    taskId: input.doc.taskId,
    tier: "canonical",
    kind,
    title: `Document: ${input.doc.logicalPath}`,
    summary: input.doc.taskId ? `Task document finalized for ${input.doc.logicalPath}` : `Canonical lab document ${input.doc.logicalPath}`,
    bodyMd: buildDocumentMarkdown(input.doc),
    data: {
      logical_path: input.doc.logicalPath,
      s3_key: input.doc.s3Key,
      filename: input.doc.filename,
      content_type: input.doc.contentType,
    },
    confidence: 0.82,
    importance: input.doc.taskId ? 85 : 90,
    sourceType: "document",
    sourceId: input.doc.id,
    authorAgentId: input.agentId,
    sourceRefs: [
      { sourceType: "document", sourceId: input.doc.id, label: "document" },
      ...(input.doc.taskId ? [{ sourceType: "task" as const, sourceId: input.doc.taskId, label: "task" }] : []),
    ],
  });
}

export async function recordManualPromotion(input: {
  labId: string;
  taskId?: string | null;
  labStateId?: string | null;
  authorAgentId: string;
  inputRecords: Array<MemoryRecordWithRefs>;
  toTier: MemoryTier;
  kind: MemoryKind;
  title: string;
  summary?: string | null;
  bodyMd: string;
  data?: Prisma.InputJsonValue | null;
  confidence?: number | null;
  importance?: number;
  sourceType: MemorySourceType;
  sourceId?: string | null;
  supersedesId?: string | null;
  expiresAt?: Date | null;
  sourceRefs?: SourceRefInput[];
}) {
  const fromTier = input.inputRecords.length === 1 ? input.inputRecords[0].tier : null;
  const job = await createPromotionJob({
    labId: input.labId,
    taskId: input.taskId,
    labStateId: input.labStateId,
    fromTier,
    toTier: input.toTier,
    triggerType: "manual_promotion",
    triggerSourceType: input.sourceType,
    triggerSourceId: input.sourceId ?? null,
    inputRecordIds: input.inputRecords.map((record) => record.id),
    summary: "Manual HCC promotion",
  });

  try {
    const derivedRefs = dedupeSourceRefs([
      ...(input.sourceRefs ?? []),
      ...input.inputRecords.flatMap((record) => record.sourceRefs.map((ref) => ({
        sourceType: ref.sourceType,
        sourceId: ref.sourceId,
        label: ref.label,
        excerpt: ref.excerpt,
        locator: ref.locator,
        metadata: ref.metadata as Prisma.InputJsonValue | null,
      }))),
    ]);

    const record = await createMemoryRecord({
      labId: input.labId,
      taskId: input.taskId,
      labStateId: input.labStateId,
      tier: input.toTier,
      kind: input.kind,
      title: input.title,
      summary: input.summary ?? null,
      bodyMd: input.bodyMd,
      data: input.data,
      confidence: input.confidence ?? null,
      importance: input.importance,
      sourceType: input.sourceType,
      sourceId: input.sourceId ?? null,
      authorAgentId: input.authorAgentId,
      createdByJobId: job.id,
      promotedFromId: input.inputRecords[0]?.id ?? null,
      supersedesId: input.supersedesId ?? null,
      promotedAt: new Date(),
      expiresAt: input.expiresAt ?? null,
      sourceRefs: derivedRefs,
    });

    await finishPromotionJob(job.id, [record.id], "Manual promotion completed");
    return record;
  } catch (error) {
    await failPromotionJob(job.id, error instanceof Error ? error.message : "Manual promotion failed");
    throw error;
  }
}
