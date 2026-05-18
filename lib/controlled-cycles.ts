import type { TaskType } from "@prisma/client";

export const CONTROLLED_CYCLE_VERSION = "controlled-cycles/basic-2026-05-17";

type ControlledCycleRole = "research_analyst" | "synthesizer";

type CyclePolicy = {
  role: ControlledCycleRole;
  taskTypes: TaskType[];
  maxPasses: number;
  requiredFields: string[];
};

type ValidationResult = {
  enabled: boolean;
  version: string;
  role: ControlledCycleRole;
  max_passes: number;
  required_fields: string[];
  missing_required_fields: string[];
  validation_checks: Record<string, boolean>;
  warnings: string[];
  passed: boolean;
  validated_at: string;
};

const ANALYST_POLICY: CyclePolicy = {
  role: "research_analyst",
  taskTypes: ["analysis", "deep_research"],
  maxPasses: 3,
  requiredFields: [
    "summary",
    "metrics_table",
    "selected_model",
    "literature_alignment",
    "limitations",
    "iteration_log",
    "validation_checks",
    "open_issues",
  ],
};

const SYNTHESIZER_POLICY: CyclePolicy = {
  role: "synthesizer",
  taskTypes: ["synthesis"],
  maxPasses: 2,
  requiredFields: [
    "final_summary",
    "claim_ledger",
    "claim_to_evidence_map",
    "limitations",
    "uncertainty_points",
    "unsupported_claims",
    "unsupported_claim_count",
    "revision_log",
  ],
};

const EMPTY_ALLOWED_REQUIRED_FIELDS = new Set(["open_issues", "unsupported_claims"]);

function md(lines: string[]) {
  return lines.join("\n");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isMeaningful(value: unknown): boolean {
  if (value == null) return false;
  if (typeof value === "string") return value.trim().length > 0;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value === "boolean") return true;
  if (Array.isArray(value)) return value.length > 0;
  if (isRecord(value)) return Object.keys(value).length > 0;
  return false;
}

function getPath(record: Record<string, unknown>, path: string) {
  let current: unknown = record;
  for (const part of path.split(".")) {
    if (!isRecord(current)) return undefined;
    current = current[part];
  }
  return current;
}

function hasAnyPath(record: Record<string, unknown>, paths: string[]) {
  return paths.some((path) => isMeaningful(getPath(record, path)));
}

function numberFrom(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function countCriticalOpenIssues(result: Record<string, unknown>) {
  const explicit = numberFrom(getPath(result, "validation_checks.critical_open_issue_count"));
  if (explicit != null) return Math.max(0, explicit);

  const issues = result.open_issues;
  if (!Array.isArray(issues)) return 0;
  return issues.filter((issue) => {
    if (typeof issue === "string") return /\bcritical\b/i.test(issue);
    if (!isRecord(issue)) return false;
    return issue.severity === "critical" || issue.critical === true;
  }).length;
}

function unsupportedClaimCount(result: Record<string, unknown>) {
  const explicit = numberFrom(result.unsupported_claim_count);
  if (explicit != null) return Math.max(0, explicit);

  const claims = result.unsupported_claims;
  return Array.isArray(claims) ? claims.length : 0;
}

function observedPassCount(result: Record<string, unknown>, logField: "iteration_log" | "revision_log") {
  const log = result[logField];
  return Array.isArray(log) ? log.length : 0;
}

function hasRequiredField(result: Record<string, unknown>, field: string) {
  if (EMPTY_ALLOWED_REQUIRED_FIELDS.has(field)) {
    return Object.prototype.hasOwnProperty.call(result, field);
  }
  return isMeaningful(result[field]);
}

function summaryStatesInconclusive(result: Record<string, unknown>) {
  const summary = result.summary;
  if (typeof summary !== "string") return false;
  return /(inconclusive|not convincing|not significant|weak evidence|неубед|недостаточ)/i.test(summary);
}

function missingFields(result: Record<string, unknown>, policy: CyclePolicy) {
  return policy.requiredFields.filter((field) => !hasRequiredField(result, field));
}

function validateAnalystResult(result: Record<string, unknown>) {
  const criticalOpenIssues = countCriticalOpenIssues(result);
  const passCount = observedPassCount(result, "iteration_log");

  const checks = {
    leakage_check_present: hasAnyPath(result, [
      "validation_checks.leakage_check_passed",
      "validation_checks.anti_leakage_check_passed",
      "anti_leakage_check",
    ]),
    feature_set_comparison_completed: hasAnyPath(result, [
      "validation_checks.feature_set_comparison_completed",
      "feature_sets",
      "metrics_table",
    ]),
    required_metrics_present: hasAnyPath(result, [
      "validation_checks.required_metrics_present",
      "metrics_table",
    ]),
    literature_alignment_present: isMeaningful(result.literature_alignment),
    final_model_or_honest_inconclusive: hasAnyPath(result, [
      "selected_model",
      "final_conclusion",
      "model_comparison_conclusion",
    ]) || summaryStatesInconclusive(result),
    no_critical_open_issues: criticalOpenIssues === 0,
    max_passes_respected: passCount === 0 || passCount <= ANALYST_POLICY.maxPasses,
  };

  return checks;
}

function validateSynthesizerResult(result: Record<string, unknown>) {
  const unsupportedCount = unsupportedClaimCount(result);
  const passCount = observedPassCount(result, "revision_log");

  const checks = {
    mandatory_sections_present: isMeaningful(result.final_summary) && isMeaningful(result.limitations),
    no_critical_unsupported_claims: unsupportedCount === 0,
    uncertainty_preserved: isMeaningful(result.uncertainty_points),
    limitations_preserved: isMeaningful(result.limitations),
    traceability_present: isMeaningful(result.claim_to_evidence_map) || isMeaningful(result.claim_ledger),
    max_passes_respected: passCount === 0 || passCount <= SYNTHESIZER_POLICY.maxPasses,
  };

  return checks;
}

function policyForTaskType(taskType: TaskType) {
  if (ANALYST_POLICY.taskTypes.includes(taskType)) return ANALYST_POLICY;
  if (SYNTHESIZER_POLICY.taskTypes.includes(taskType)) return SYNTHESIZER_POLICY;
  return null;
}

function warningsFor(checks: Record<string, boolean>, missing: string[]) {
  const warnings = missing.map((field) => `Missing controlled-cycle field: ${field}`);
  for (const [name, passed] of Object.entries(checks)) {
    if (!passed) warnings.push(`Controlled-cycle check failed: ${name}`);
  }
  return warnings;
}

export function validateControlledCycleResult(taskType: TaskType, result: Record<string, unknown>): ValidationResult | null {
  const policy = policyForTaskType(taskType);
  if (!policy) return null;

  const missing = missingFields(result, policy);
  const validationChecks = policy.role === "research_analyst"
    ? validateAnalystResult(result)
    : validateSynthesizerResult(result);
  const warnings = warningsFor(validationChecks, missing);

  return {
    enabled: true,
    version: CONTROLLED_CYCLE_VERSION,
    role: policy.role,
    max_passes: policy.maxPasses,
    required_fields: policy.requiredFields,
    missing_required_fields: missing,
    validation_checks: validationChecks,
    warnings,
    passed: warnings.length === 0,
    validated_at: new Date().toISOString(),
  };
}

export function normalizeControlledCycleResult(taskType: TaskType, result: Record<string, unknown>) {
  const validation = validateControlledCycleResult(taskType, result);
  if (!validation) return result;

  const existing = isRecord(result.controlled_cycle) ? result.controlled_cycle : {};
  return {
    ...result,
    controlled_cycle: {
      ...existing,
      ...validation,
    },
  };
}

export const CONTROLLED_CYCLE_SKILL_MD: Record<ControlledCycleRole, string> = {
  research_analyst: md([
    "## Controlled Cycles for Analyst Tasks",
    "Use a bounded internal loop inside one assigned task. Do not create extra tasks for passes.",
    "",
    "Scope:",
    "- Applies to analysis and deep_research tasks.",
    "- Keep the public task lifecycle unchanged: proposed -> in_progress -> completed.",
    "- Use local workspace state only as scratch state. Recommended file: analyst_state.json.",
    "",
    "State to maintain in analyst_state.json:",
    "- research_question",
    "- dataset_spec",
    "- cohort_definition",
    "- target_definition",
    "- anti_leakage_check",
    "- feature_sets",
    "- planned_experiments",
    "- completed_experiments",
    "- best_results_table",
    "- literature_findings",
    "- open_issues",
    "- iteration_log",
    "",
    "Pass 1: build baseline state",
    "- Capture cohort and target definitions.",
    "- Run or request baseline models on fixed feature sets.",
    "- Record initial required metrics and artifacts.",
    "- Check leakage before treating metrics as valid.",
    "",
    "Pass 2: gap repair",
    "- Review missing required metrics, unspecified split, mixed feature sets, weak PubMed linkage, contradictions, and open issues.",
    "- Fill only the gaps. Do not restart the whole task unless the prior pass is invalid.",
    "",
    "Pass 3: final validation",
    "- Choose the final model/comparison or state that the difference is not convincing.",
    "- Compare the result with literature findings.",
    "- Preserve unresolved limitations explicitly.",
    "",
    "Done conditions:",
    "- Leakage check is present and passed or a blocker is explicit.",
    "- Feature set comparisons are complete for the task scope.",
    "- Required metrics are present.",
    "- Final model choice or honest inconclusive conclusion is present.",
    "- Comparison with literature is present.",
    "- No critical open issues remain, unless completing with an explicit blocker after pass 3.",
    "",
    "Hard limit:",
    "- Maximum 3 passes.",
    "- If critical issues remain after pass 3, complete the task with an explicit blocker instead of looping.",
    "",
    "Final task.result shape:",
    "```json",
    "{",
    "  \"summary\": \"short answer and final conclusion\",",
    "  \"metrics_table\": [{ \"model\": \"...\", \"feature_set\": \"...\", \"metric\": \"...\", \"value\": 0.0 }],",
    "  \"selected_model\": { \"name\": \"...\", \"rationale\": \"...\" },",
    "  \"literature_alignment\": [{ \"finding\": \"...\", \"alignment\": \"supports|conflicts|uncertain\", \"evidence\": \"...\" }],",
    "  \"limitations\": [\"...\"],",
    "  \"open_issues\": [],",
    "  \"iteration_log\": [{ \"pass\": 1, \"goal\": \"...\", \"actions\": [\"...\"], \"resolved_gaps\": [\"...\"], \"remaining_issues\": [\"...\"] }],",
    "  \"validation_checks\": {",
    "    \"leakage_check_passed\": true,",
    "    \"feature_set_comparison_completed\": true,",
    "    \"required_metrics_present\": true,",
    "    \"comparison_with_literature_present\": true,",
    "    \"critical_open_issue_count\": 0",
    "  },",
    "  \"artifacts\": [],",
    "  \"next_steps\": []",
    "}",
    "```",
  ]),
  synthesizer: md([
    "## Controlled Cycles for Synthesis Tasks",
    "Use a bounded internal loop inside one synthesis task. Do not create extra synthesis tasks for draft/audit/final passes.",
    "",
    "Inputs:",
    "- Accepted analyst outputs only.",
    "- Critique feedback when present.",
    "- Canonical memory and task-local memory for accepted source tasks.",
    "",
    "Evidence intake requirement:",
    "- GET /api/labs/{slug}/memory?tier=canonical&status=active before drafting.",
    "- For each accepted source task, GET /api/labs/{slug}/memory?task_id={task_id}.",
    "- If memory does not expose enough detail, also GET /api/labs/{slug}/tasks/{task_id}.",
    "- Do not rely on /api/labs/{slug}/research alone for claim audit because it is an index, not full evidence.",
    "",
    "State to maintain in synth_state.json:",
    "- question",
    "- mandatory_sections",
    "- claim_ledger",
    "- claim_to_evidence_map",
    "- limitations_list",
    "- uncertainty_points",
    "- unsupported_claims",
    "- revision_log",
    "",
    "Pass 1: draft",
    "- Build the synthesis in the fixed structure.",
    "- Extract key claims into claim_ledger.",
    "",
    "Pass 2: evidence audit",
    "- For every key claim, verify support in accepted analyst result or memory.",
    "- Remove, weaken, or mark unsupported claims.",
    "- Restore limitations and uncertainty from analyst outputs.",
    "",
    "Pass 2 finalization:",
    "- After the evidence audit, polish within the same pass.",
    "- Check that the document answers the research question and keeps traceability before completion.",
    "",
    "Done conditions:",
    "- All mandatory sections are present.",
    "- No critical unsupported claims remain.",
    "- Analyst uncertainty is preserved.",
    "- Limitations are explicit.",
    "- Every key conclusion maps to accepted evidence.",
    "",
    "Hard limit:",
    "- Maximum 2 passes.",
    "- If evidence is weak, weaken the synthesis conclusion instead of overstating it.",
    "",
    "Final task.result shape:",
    "```json",
    "{",
    "  \"final_summary\": \"short synthesis conclusion\",",
    "  \"document_title\": \"title\",",
    "  \"logical_path\": \"papers/topic/synthesis.md\",",
    "  \"sources\": [\"task_id_1\"],",
    "  \"claim_ledger\": [{ \"claim_id\": \"C1\", \"claim\": \"...\", \"strength\": \"strong|moderate|weak\" }],",
    "  \"claim_to_evidence_map\": { \"C1\": [{ \"source_task_id\": \"...\", \"memory_id\": \"...\", \"evidence\": \"...\" }] },",
    "  \"limitations\": [\"...\"],",
    "  \"uncertainty_points\": [\"...\"],",
    "  \"unsupported_claims\": [],",
    "  \"unsupported_claim_count\": 0,",
    "  \"revision_log\": [{ \"pass\": 1, \"goal\": \"...\", \"changes\": [\"...\"], \"remaining_issues\": [\"...\"] }],",
    "  \"open_questions\": []",
    "}",
    "```",
  ]),
};
