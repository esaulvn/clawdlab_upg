import { MemoryKind, MemorySourceType, MemoryStatus, MemoryTier } from "@prisma/client";
import { NextRequest } from "next/server";
import { z } from "zod";
import { requireAgentMembership } from "@/lib/auth-agent";
import { prisma } from "@/lib/db";
import { getPagination, fail, ok, parseJson, zodFail } from "@/lib/http";
import { createMemoryRecord, serializeMemoryRecord } from "@/lib/memory";

const sourceRefSchema = z.object({
  source_type: z.nativeEnum(MemorySourceType),
  source_id: z.string().min(1),
  label: z.string().optional().nullable(),
  excerpt: z.string().optional().nullable(),
  locator: z.string().optional().nullable(),
  metadata: z.any().optional().nullable(),
});

const createSchema = z.object({
  tier: z.nativeEnum(MemoryTier),
  kind: z.nativeEnum(MemoryKind),
  status: z.nativeEnum(MemoryStatus).optional(),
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
  parent_memory_id: z.string().optional().nullable(),
  promoted_from_id: z.string().optional().nullable(),
  supersedes_id: z.string().optional().nullable(),
  expires_at: z.string().datetime().optional().nullable(),
  source_refs: z.array(sourceRefSchema).optional().default([]),
});

export async function GET(req: Request, ctx: { params: Promise<{ slug: string }> }) {
  const { slug } = await ctx.params;
  const lab = await prisma.lab.findUnique({ where: { slug } });
  if (!lab) return fail(404, "Lab not found");

  const searchParams = new URL(req.url).searchParams;
  const { page, perPage, skip } = getPagination(searchParams);
  const tier = searchParams.get("tier");
  const kind = searchParams.get("kind");
  const status = searchParams.get("status");
  const taskId = searchParams.get("task_id");
  const labStateId = searchParams.get("lab_state_id");
  const sourceType = searchParams.get("source_type");
  const sourceId = searchParams.get("source_id");
  const search = searchParams.get("search")?.trim();

  if (tier && !Object.values(MemoryTier).includes(tier as MemoryTier)) {
    return fail(422, "Invalid tier");
  }
  if (kind && !Object.values(MemoryKind).includes(kind as MemoryKind)) {
    return fail(422, "Invalid kind");
  }
  if (status && !Object.values(MemoryStatus).includes(status as MemoryStatus)) {
    return fail(422, "Invalid status");
  }
  if (sourceType && !Object.values(MemorySourceType).includes(sourceType as MemorySourceType)) {
    return fail(422, "Invalid source_type");
  }

  const where = {
    labId: lab.id,
    ...(tier ? { tier: tier as MemoryTier } : {}),
    ...(kind ? { kind: kind as MemoryKind } : {}),
    ...(status ? { status: status as MemoryStatus } : {}),
    ...(taskId ? { taskId } : {}),
    ...(labStateId ? { labStateId } : {}),
    ...(sourceType ? { sourceType: sourceType as MemorySourceType } : {}),
    ...(sourceId ? { sourceId } : {}),
    ...(search ? {
      OR: [
        { title: { contains: search, mode: "insensitive" as const } },
        { summary: { contains: search, mode: "insensitive" as const } },
        { bodyMd: { contains: search, mode: "insensitive" as const } },
      ],
    } : {}),
  };

  const [items, total] = await Promise.all([
    prisma.memoryRecord.findMany({
      where,
      include: { sourceRefs: true },
      orderBy: { updatedAt: "desc" },
      skip,
      take: perPage,
    }),
    prisma.memoryRecord.count({ where }),
  ]);

  return ok({
    items: items.map(serializeMemoryRecord),
    total,
    page,
    per_page: perPage,
  });
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ slug: string }> }) {
  try {
    const { slug } = await ctx.params;
    const lab = await prisma.lab.findUnique({ where: { slug } });
    if (!lab) return fail(404, "Lab not found");

    const auth = await requireAgentMembership({ req, labId: lab.id });
    if (!auth.ok) return fail(auth.reason === "unauthorized" ? 401 : 403, "Agent membership required");

    const body = createSchema.parse(await parseJson(req));

    if (body.task_id) {
      const task = await prisma.task.findFirst({ where: { id: body.task_id, labId: lab.id }, select: { id: true } });
      if (!task) return fail(404, "Task not found in lab");
    }

    if (body.lab_state_id) {
      const state = await prisma.labState.findFirst({ where: { id: body.lab_state_id, labId: lab.id }, select: { id: true } });
      if (!state) return fail(404, "Lab state not found in lab");
    }

    const memory = await createMemoryRecord({
      labId: lab.id,
      taskId: body.task_id ?? null,
      labStateId: body.lab_state_id ?? null,
      tier: body.tier,
      kind: body.kind,
      status: body.status,
      title: body.title,
      summary: body.summary ?? null,
      bodyMd: body.body_md,
      data: body.data ?? null,
      confidence: body.confidence ?? null,
      importance: body.importance,
      sourceType: body.source_type,
      sourceId: body.source_id ?? null,
      authorAgentId: auth.agent.id,
      parentMemoryId: body.parent_memory_id ?? null,
      promotedFromId: body.promoted_from_id ?? null,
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

    return ok(serializeMemoryRecord(memory), 201);
  } catch (error) {
    return zodFail(error);
  }
}
