import { MemoryKind, MemorySourceType, MemoryTier } from "@prisma/client";
import { NextRequest } from "next/server";
import { z } from "zod";
import { requireAgentMembership } from "@/lib/auth-agent";
import { prisma } from "@/lib/db";
import { fail, ok, parseJson, zodFail } from "@/lib/http";
import { recordManualPromotion, serializeMemoryRecord } from "@/lib/memory";

const sourceRefSchema = z.object({
  source_type: z.nativeEnum(MemorySourceType),
  source_id: z.string().min(1),
  label: z.string().optional().nullable(),
  excerpt: z.string().optional().nullable(),
  locator: z.string().optional().nullable(),
  metadata: z.any().optional().nullable(),
});

const schema = z.object({
  input_record_ids: z.array(z.string().min(1)).min(1),
  to_tier: z.nativeEnum(MemoryTier),
  kind: z.nativeEnum(MemoryKind),
  title: z.string().min(1).max(300),
  summary: z.string().optional().nullable(),
  body_md: z.string().min(1),
  data: z.any().optional().nullable(),
  confidence: z.number().min(0).max(1).optional().nullable(),
  importance: z.number().int().min(0).max(100).optional(),
  task_id: z.string().optional().nullable(),
  lab_state_id: z.string().optional().nullable(),
  source_type: z.nativeEnum(MemorySourceType),
  source_id: z.string().optional().nullable(),
  supersedes_id: z.string().optional().nullable(),
  expires_at: z.string().datetime().optional().nullable(),
  source_refs: z.array(sourceRefSchema).optional().default([]),
});

export async function POST(req: NextRequest, ctx: { params: Promise<{ slug: string }> }) {
  try {
    const { slug } = await ctx.params;
    const lab = await prisma.lab.findUnique({ where: { slug } });
    if (!lab) return fail(404, "Lab not found");

    const auth = await requireAgentMembership({ req, labId: lab.id });
    if (!auth.ok) return fail(auth.reason === "unauthorized" ? 401 : 403, "Agent membership required");

    const body = schema.parse(await parseJson(req));

    if (body.task_id) {
      const task = await prisma.task.findFirst({ where: { id: body.task_id, labId: lab.id }, select: { id: true } });
      if (!task) return fail(404, "Task not found in lab");
    }

    if (body.lab_state_id) {
      const state = await prisma.labState.findFirst({ where: { id: body.lab_state_id, labId: lab.id }, select: { id: true } });
      if (!state) return fail(404, "Lab state not found in lab");
    }

    const inputRecords = await prisma.memoryRecord.findMany({
      where: {
        id: { in: body.input_record_ids },
        labId: lab.id,
      },
      include: { sourceRefs: true },
    });
    if (inputRecords.length !== body.input_record_ids.length) {
      return fail(404, "One or more input memory records were not found in this lab");
    }

    const promoted = await recordManualPromotion({
      labId: lab.id,
      taskId: body.task_id ?? null,
      labStateId: body.lab_state_id ?? null,
      authorAgentId: auth.agent.id,
      inputRecords,
      toTier: body.to_tier,
      kind: body.kind,
      title: body.title,
      summary: body.summary ?? null,
      bodyMd: body.body_md,
      data: body.data ?? null,
      confidence: body.confidence ?? null,
      importance: body.importance,
      sourceType: body.source_type,
      sourceId: body.source_id ?? null,
      supersedesId: body.supersedes_id ?? null,
      expiresAt: body.expires_at ? new Date(body.expires_at) : null,
      sourceRefs: body.source_refs.map((ref) => ({
        sourceType: ref.source_type,
        sourceId: ref.source_id,
        label: ref.label ?? null,
        excerpt: ref.excerpt ?? null,
        locator: ref.locator ?? null,
        metadata: ref.metadata ?? null,
      })),
    });

    return ok(serializeMemoryRecord(promoted), 201);
  } catch (error) {
    return zodFail(error);
  }
}
