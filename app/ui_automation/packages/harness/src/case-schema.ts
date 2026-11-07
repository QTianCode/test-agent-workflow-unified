import { z } from "zod";
import { EVIDENCE_ARTIFACTS, EVIDENCE_EVENTS } from "./evidence-policy.js";

const RequiredInputSchema = z.object({
  name: z.string().min(1),
  secret: z.boolean(),
  required: z.boolean(),
  description: z.string().min(1).optional(),
});

const RetryConfigSchema = z.object({
  maxAttemptsPerStep: z.number().int().min(1).max(10).default(3),
  maxFlowRestarts: z.number().int().min(0).max(3).default(1),
  visualMaxAttempts: z.number().int().min(1).max(5).default(2),
}).default({});

const VisualConfigSchema = z.object({
  allowed: z.boolean(),
  required: z.boolean(),
  autoExecuteConfidence: z.number().min(0).max(1),
});

const FrameTargetSchema = z.object({
  selector: z.string().min(1).optional(),
  name: z.string().min(1).optional(),
  urlPattern: z.string().min(1).optional(),
}).refine((value) => value.selector || value.name || value.urlPattern, {
  message: "at least one frame target is required",
});

const StepContextSchema = z.object({
  frame: FrameTargetSchema.optional(),
}).optional();

const StepOutputSchema = z.object({
  name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
  sensitive: z.literal(false),
});

/**
 * Case 级登录态复用配置。仅当显式声明时才启用（默认全量登录），
 * 生效范围由 profile 的 origins 白名单 + 账号 + TTL 三维限定。
 */
const CaseAuthSchema = z.object({
  /** auth-store 中的 profile key，同 case 命名规则。 */
  profile: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  /**
   * reuse：命中有效登录态则注入并跳过 phase=auth 步骤，否则回退全量登录；
   * fresh：强制全量登录，登录成功后刷新（覆盖保存）该 profile。
   * 保持 optional（缺省由执行器按 "reuse" 处理），避免 zod default 造成
   * parseWithSchema 的 Input/Output 类型分叉。
   */
  mode: z.enum(["reuse", "fresh"]).optional(),
  /** 登录态有效期（小时），超过按过期作废。缺省由执行器按 8 处理。 */
  ttlHours: z.number().positive().max(720).optional(),
  /**
   * 可选：哪个 requiredInput 的值标识登录账号。捕获登录态时记录该值，
   * 复用时输入值与记录不符即回退全量登录——防止同站点多账号串用登录态。
   */
  accountInput: z.string().min(1).optional(),
  /** 登录态允许生效的 origin 白名单（含协议）。必须包含 entry 所在 origin。 */
  origins: z.array(z.string().regex(/^https?:\/\//)).min(1),
  /**
   * 注入登录态后的有效性验证断言（与步骤断言同结构）。
   * 验证失败即作废该登录态并回退全量登录，避免过期态造成鬼失败。
   */
  verify: z.record(z.unknown()),
  /**
   * 复用路径下的起始落地页（登录成功后的入口，如 /super 首页）。
   * 缺省时使用 entry.url——但 entry 通常是登录页，复用时应显式声明落地页。
   */
  landingUrl: z.string().url().optional(),
}).strict();

// 从 evidence-policy 的单一来源派生,避免枚举在两处漂移。
const EvidenceOnSchema = z.enum(EVIDENCE_EVENTS);
const EvidenceIncludeSchema = z.enum(EVIDENCE_ARTIFACTS);
const EvidencePolicySchema = z.object({
  on: z.array(EvidenceOnSchema).min(1).optional(),
  include: z.array(EvidenceIncludeSchema).min(1).optional(),
}).refine((value) => value.on !== undefined || value.include !== undefined, {
  message: "evidence must configure on or include",
});

const CaseStepSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  annotation: z.string().min(1),
  records: z.array(z.string().min(1)).min(1),
  action: z.record(z.unknown()),
  sideEffect: z.enum(["none", "read", "write", "payment"]).optional(),
  context: StepContextSchema,
  output: StepOutputSchema.optional(),
  evidence: EvidencePolicySchema.optional(),
  /**
   * 步骤所属阶段。`auth` 标记登录流程步骤：当登录态复用命中时这些步骤被跳过；
   * 复用失败回退时正常执行并在成功后刷新登录态。缺省/`business` 为业务步骤。
   * 保持 optional（而非 zod default），使既有直接构造 CaseDefinition 的代码不受影响。
   */
  phase: z.enum(["auth", "business"]).optional(),
  // 视觉动作后的结构化验证断言；未声明时视觉验证记为 unavailable。
  verify: z.record(z.unknown()).optional(),
});

const CaseDefinitionSchema = z.object({
  schemaVersion: z.literal("case.v1"),
  name: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  title: z.string().min(1),
  description: z.string().min(1),
  platform: z.enum(["web", "desktop", "mobile"]),
  driver: z.object({
    kind: z.string().min(1),
    browser: z.enum(["chromium"]).optional(),
  }),
  entry: z.object({ url: z.string().url() }),
  requiredInputs: z.array(RequiredInputSchema),
  successAssertions: z.array(z.record(z.unknown())),
  evidence: EvidencePolicySchema.optional(),
  visual: VisualConfigSchema.optional(),
  /** 登录态复用配置。未声明 = 全量登录，行为与历史版本完全一致。 */
  auth: CaseAuthSchema.optional(),
  retry: RetryConfigSchema,
  status: z.enum(["active", "needs-review", "unstable"]),
  steps: z.array(CaseStepSchema).min(1),
});

const CaseVersionSchema = z.object({
  schemaVersion: z.literal("case-script.v1"),
  caseName: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  version: z.string().regex(/^v\d{3}$/),
  script: z.record(z.unknown()),
  createdAt: z.string().datetime({ offset: true }),
  parentVersion: z.string().regex(/^v\d{3}$/).optional(),
});

const CurrentPointerSchema = z.object({
  case: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  currentVersion: z.string().regex(/^v\d{3}$/),
  updatedAt: z.string().optional(),
  reason: z.string().min(1).optional(),
});

export type RequiredInput = z.infer<typeof RequiredInputSchema>;
export type RetryConfig = z.output<typeof RetryConfigSchema>;
type RetryConfigInput = {
  maxAttemptsPerStep?: number | undefined;
  maxFlowRestarts?: number | undefined;
  visualMaxAttempts?: number | undefined;
};
export type VisualConfig = z.infer<typeof VisualConfigSchema>;
export type CaseStep = z.infer<typeof CaseStepSchema>;
export type EvidencePolicy = z.infer<typeof EvidencePolicySchema>;
export type CaseAuthConfig = z.infer<typeof CaseAuthSchema>;
export type CaseDefinition = Omit<z.output<typeof CaseDefinitionSchema>, "retry"> & { retry?: RetryConfigInput | undefined };

/** auth.mode 缺省值：命中有效登录态则复用，否则回退全量登录。 */
export const DEFAULT_AUTH_MODE: "reuse" | "fresh" = "reuse";
/** auth.ttlHours 缺省值（小时）。 */
export const DEFAULT_AUTH_TTL_HOURS = 8;

/** 填齐 auth 配置的缺省值，供执行器与 dry-run 共用，避免默认值在两处漂移。 */
export function resolveAuthDefaults(auth: CaseAuthConfig): { profile: string; mode: "reuse" | "fresh"; ttlHours: number; origins: string[]; verify: Record<string, unknown>; landingUrl?: string; accountInput?: string } {
  return {
    profile: auth.profile,
    mode: auth.mode ?? DEFAULT_AUTH_MODE,
    ttlHours: auth.ttlHours ?? DEFAULT_AUTH_TTL_HOURS,
    origins: auth.origins,
    verify: auth.verify,
    ...(auth.landingUrl === undefined ? {} : { landingUrl: auth.landingUrl }),
    ...(auth.accountInput === undefined ? {} : { accountInput: auth.accountInput }),
  };
}
export type CaseVersion = z.infer<typeof CaseVersionSchema>;
export type CurrentPointer = z.infer<typeof CurrentPointerSchema>;

function formatError(label: string, error: z.ZodError): Error {
  const issues = error.issues.map((issue) => `${issue.path.join(".") || "root"}: ${issue.message}`).join("; ");
  return new Error(`INVALID_CASE ${label}: ${issues}`);
}

function parseWithSchema<T>(label: string, schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw formatError(label, result.error);
  return result.data;
}

export function parseCaseDefinition(value: unknown): CaseDefinition {
  return parseWithSchema("definition", CaseDefinitionSchema, value);
}

export function parseCaseVersion(value: unknown): CaseVersion {
  return parseWithSchema("version", CaseVersionSchema, value);
}

export function parseCurrentPointer(value: unknown): CurrentPointer {
  return parseWithSchema("current", CurrentPointerSchema, value);
}
