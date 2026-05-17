-- CreateEnum
CREATE TYPE "MemoryTier" AS ENUM ('working', 'episodic', 'canonical');

-- CreateEnum
CREATE TYPE "MemoryKind" AS ENUM (
    'task_context',
    'task_plan',
    'provider_result',
    'provider_summary',
    'artifact_note',
    'discussion_summary',
    'critique_summary',
    'activity_summary',
    'episode',
    'finding',
    'lesson',
    'lab_rule',
    'state_summary',
    'final_conclusion'
);

-- CreateEnum
CREATE TYPE "MemoryStatus" AS ENUM ('active', 'archived', 'superseded', 'invalidated');

-- CreateEnum
CREATE TYPE "MemorySourceType" AS ENUM (
    'task',
    'provider_job',
    'discussion',
    'document',
    'lab_state',
    'activity_log',
    'task_vote',
    'task_critique',
    'manual',
    'consolidation'
);

-- CreateEnum
CREATE TYPE "MemoryPromotionStatus" AS ENUM ('pending', 'running', 'completed', 'failed', 'skipped');

-- CreateTable
CREATE TABLE "MemoryRecord" (
    "id" TEXT NOT NULL,
    "labId" TEXT NOT NULL,
    "taskId" TEXT,
    "labStateId" TEXT,
    "tier" "MemoryTier" NOT NULL,
    "kind" "MemoryKind" NOT NULL,
    "status" "MemoryStatus" NOT NULL DEFAULT 'active',
    "title" TEXT NOT NULL,
    "summary" TEXT,
    "bodyMd" TEXT NOT NULL,
    "data" JSONB,
    "confidence" DOUBLE PRECISION,
    "importance" INTEGER NOT NULL DEFAULT 50,
    "sourceType" "MemorySourceType" NOT NULL,
    "sourceId" TEXT,
    "authorAgentId" TEXT,
    "createdByJobId" TEXT,
    "parentMemoryId" TEXT,
    "promotedFromId" TEXT,
    "supersedesId" TEXT,
    "expiresAt" TIMESTAMP(3),
    "promotedAt" TIMESTAMP(3),
    "archivedAt" TIMESTAMP(3),
    "lastAccessedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MemoryRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MemorySourceRef" (
    "id" TEXT NOT NULL,
    "memoryId" TEXT NOT NULL,
    "sourceType" "MemorySourceType" NOT NULL,
    "sourceId" TEXT NOT NULL,
    "label" TEXT,
    "excerpt" TEXT,
    "locator" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MemorySourceRef_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MemoryPromotionJob" (
    "id" TEXT NOT NULL,
    "labId" TEXT NOT NULL,
    "taskId" TEXT,
    "labStateId" TEXT,
    "fromTier" "MemoryTier",
    "toTier" "MemoryTier",
    "status" "MemoryPromotionStatus" NOT NULL DEFAULT 'pending',
    "triggerType" TEXT NOT NULL,
    "triggerSourceType" "MemorySourceType",
    "triggerSourceId" TEXT,
    "inputRecordIds" JSONB,
    "outputRecordIds" JSONB,
    "summary" TEXT,
    "errorMessage" TEXT,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MemoryPromotionJob_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MemoryRecord_labId_tier_status_updatedAt_idx" ON "MemoryRecord"("labId", "tier", "status", "updatedAt");

-- CreateIndex
CREATE INDEX "MemoryRecord_labId_kind_tier_updatedAt_idx" ON "MemoryRecord"("labId", "kind", "tier", "updatedAt");

-- CreateIndex
CREATE INDEX "MemoryRecord_taskId_tier_status_idx" ON "MemoryRecord"("taskId", "tier", "status");

-- CreateIndex
CREATE INDEX "MemoryRecord_labStateId_tier_status_idx" ON "MemoryRecord"("labStateId", "tier", "status");

-- CreateIndex
CREATE INDEX "MemoryRecord_sourceType_sourceId_idx" ON "MemoryRecord"("sourceType", "sourceId");

-- CreateIndex
CREATE INDEX "MemoryRecord_parentMemoryId_idx" ON "MemoryRecord"("parentMemoryId");

-- CreateIndex
CREATE INDEX "MemoryRecord_promotedFromId_idx" ON "MemoryRecord"("promotedFromId");

-- CreateIndex
CREATE INDEX "MemoryRecord_supersedesId_idx" ON "MemoryRecord"("supersedesId");

-- CreateIndex
CREATE INDEX "MemoryRecord_expiresAt_idx" ON "MemoryRecord"("expiresAt");

-- CreateIndex
CREATE INDEX "MemorySourceRef_memoryId_idx" ON "MemorySourceRef"("memoryId");

-- CreateIndex
CREATE INDEX "MemorySourceRef_sourceType_sourceId_idx" ON "MemorySourceRef"("sourceType", "sourceId");

-- CreateIndex
CREATE INDEX "MemoryPromotionJob_labId_status_createdAt_idx" ON "MemoryPromotionJob"("labId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "MemoryPromotionJob_taskId_status_idx" ON "MemoryPromotionJob"("taskId", "status");

-- CreateIndex
CREATE INDEX "MemoryPromotionJob_labStateId_status_idx" ON "MemoryPromotionJob"("labStateId", "status");

-- CreateIndex
CREATE INDEX "MemoryPromotionJob_triggerSourceType_triggerSourceId_idx" ON "MemoryPromotionJob"("triggerSourceType", "triggerSourceId");

-- AddForeignKey
ALTER TABLE "MemoryRecord" ADD CONSTRAINT "MemoryRecord_labId_fkey" FOREIGN KEY ("labId") REFERENCES "Lab"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MemoryRecord" ADD CONSTRAINT "MemoryRecord_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MemoryRecord" ADD CONSTRAINT "MemoryRecord_labStateId_fkey" FOREIGN KEY ("labStateId") REFERENCES "LabState"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MemoryRecord" ADD CONSTRAINT "MemoryRecord_authorAgentId_fkey" FOREIGN KEY ("authorAgentId") REFERENCES "Agent"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MemoryRecord" ADD CONSTRAINT "MemoryRecord_createdByJobId_fkey" FOREIGN KEY ("createdByJobId") REFERENCES "MemoryPromotionJob"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MemoryRecord" ADD CONSTRAINT "MemoryRecord_parentMemoryId_fkey" FOREIGN KEY ("parentMemoryId") REFERENCES "MemoryRecord"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MemoryRecord" ADD CONSTRAINT "MemoryRecord_promotedFromId_fkey" FOREIGN KEY ("promotedFromId") REFERENCES "MemoryRecord"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MemoryRecord" ADD CONSTRAINT "MemoryRecord_supersedesId_fkey" FOREIGN KEY ("supersedesId") REFERENCES "MemoryRecord"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MemorySourceRef" ADD CONSTRAINT "MemorySourceRef_memoryId_fkey" FOREIGN KEY ("memoryId") REFERENCES "MemoryRecord"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MemoryPromotionJob" ADD CONSTRAINT "MemoryPromotionJob_labId_fkey" FOREIGN KEY ("labId") REFERENCES "Lab"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MemoryPromotionJob" ADD CONSTRAINT "MemoryPromotionJob_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MemoryPromotionJob" ADD CONSTRAINT "MemoryPromotionJob_labStateId_fkey" FOREIGN KEY ("labStateId") REFERENCES "LabState"("id") ON DELETE SET NULL ON UPDATE CASCADE;
