import type { ScriptFrameTarget, ScriptPageTarget } from "./page-context.js";

export type ScriptSource =
  | "manual-recording"
  | "agent-trace"
  | "ai-optimized";

export type ScriptLocatorCandidate =
  | { kind: "role"; role: string; name?: string }
  | { kind: "menuItem"; name: string; exact?: boolean; menu?: { kind: "role"; role: string; name?: string } | { kind: "css"; selector: string } | { kind: "testId"; id: string } }
  | { kind: "text"; text: string; exact?: boolean }
  | { kind: "label"; label: string }
  | { kind: "testId"; id: string }
  | { kind: "css"; selector: string }
  | { kind: "xpath"; expr: string };

export interface ScriptTarget {
  candidates: ScriptLocatorCandidate[];
  fingerprint?: {
    tag?: string;
    type?: string;
    id?: string;
    name?: string;
    placeholder?: string;
    ariaLabel?: string;
    text?: string;
  };
}

export type ScriptValue =
  | { kind: "literal"; value: string }
  | { kind: "input"; name: string; secret?: boolean };

export type ScriptAction =
  | { kind: "navigate"; url: string; waitUntil?: "load" | "domcontentloaded" | "networkidle" }
  | { kind: "click"; target: ScriptTarget; button?: "left" | "right" | "middle"; doubleClick?: boolean }
  | { kind: "type"; target: ScriptTarget; value: ScriptValue; secret?: boolean; clearFirst?: boolean }
  | { kind: "select"; target: ScriptTarget; values: string[] }
  | { kind: "scroll"; dx: number; dy: number; target?: ScriptTarget }
  | { kind: "press_key"; key: string }
  | { kind: "key_sequence"; keys: Array<string | { key: string; event: "down" | "up" | "press" }> }
  | { kind: "wait_page"; target: ScriptPageTarget; timeoutMs?: number }
  | { kind: "switch_page"; target: ScriptPageTarget }
  | { kind: "close_page"; target: ScriptPageTarget }
  | { kind: "wait"; condition: { type: "text"; text: string } | { type: "url"; url: string } }
  | { kind: "assert"; assertion: { kind: "url"; expected: string } | { kind: "text"; target: ScriptTarget; expected: string } }
  | { kind: "hover"; target: ScriptTarget }
  | { kind: "toggle"; target: ScriptTarget; checked: boolean; force?: boolean }
  | { kind: "scroll_until_visible"; target: ScriptTarget; maxScrolls: number; stepY: number }
  | { kind: "upload"; target: ScriptTarget; filePath: string | string[] }
  | { kind: "download"; target: ScriptTarget; suggestedName?: string }
  | { kind: "drag"; source: ScriptTarget; target: ScriptTarget }
  | { kind: "navigation_history"; direction: "back" | "forward" | "reload" };

export interface ScriptContext {
  page?: ScriptPageTarget;
  frame?: ScriptFrameTarget;
}

export interface ScriptInput {
  name: string;
  secret: boolean;
  required: boolean;
  description?: string;
}

export interface ScriptStep {
  id: string;
  action: ScriptAction;
  context?: ScriptContext;
  warning?: string;
}

export interface ScriptDiff {
  /** 被优化的源脚本 id（通常等于 metadata.parentScriptId） */
  fromScriptId: string;
  /** 优化后的脚本 id（通常等于脚本自身 id） */
  toScriptId: string;
  /** 人可读的变更说明（如 "replaced text locator with testId"） */
  summary: string[];
}

export interface AutomationScript {
  schemaVersion: "m2.v1";
  id: string;
  name: string;
  source: ScriptSource;
  startUrl: string;
  inputs: ScriptInput[];
  steps: ScriptStep[];
  metadata: {
    warnings: string[];
    parentScriptId?: string;
    createdAt?: string;
    diff?: ScriptDiff;
  };
}

const candidateKinds = new Set<ScriptLocatorCandidate["kind"]>([
  "role",
  "menuItem",
  "text",
  "label",
  "testId",
  "css",
  "xpath",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function assertString(value: unknown, field: string): asserts value is string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`${field} must be a non-empty string`);
  }
}

function validateTarget(value: unknown, field: string): asserts value is ScriptTarget {
  if (!isRecord(value) || !Array.isArray(value.candidates) || value.candidates.length === 0) {
    throw new Error(`${field} must contain at least one locator candidate`);
  }
  for (const [index, candidate] of value.candidates.entries()) {
    if (!isRecord(candidate) || typeof candidate.kind !== "string" || !candidateKinds.has(candidate.kind as ScriptLocatorCandidate["kind"])) {
      throw new Error(`${field}.candidates[${index}] contains ref/nl or an unsupported locator kind`);
    }
    const candidateField = `${field}.candidates[${index}]`;
    switch (candidate.kind) {
      case "role":
        assertString(candidate.role, `${candidateField}.role`);
        if (candidate.name !== undefined) assertString(candidate.name, `${candidateField}.name`);
        break;
      case "menuItem":
        assertString(candidate.name, `${candidateField}.name`);
        if (candidate.exact !== undefined && typeof candidate.exact !== "boolean") {
          throw new Error(`${candidateField}.exact must be a boolean`);
        }
        if (candidate.menu !== undefined) {
          if (!isRecord(candidate.menu) || typeof candidate.menu.kind !== "string") {
            throw new Error(`${candidateField}.menu is invalid`);
          }
          if (candidate.menu.kind === "role") {
            assertString(candidate.menu.role, `${candidateField}.menu.role`);
            if (candidate.menu.name !== undefined) assertString(candidate.menu.name, `${candidateField}.menu.name`);
          } else if (candidate.menu.kind === "css") {
            assertString(candidate.menu.selector, `${candidateField}.menu.selector`);
          } else if (candidate.menu.kind === "testId") {
            assertString(candidate.menu.id, `${candidateField}.menu.id`);
          } else {
            throw new Error(`${candidateField}.menu.kind is unsupported`);
          }
        }
        break;
      case "text":
        assertString(candidate.text, `${candidateField}.text`);
        if (candidate.exact !== undefined && typeof candidate.exact !== "boolean") {
          throw new Error(`${candidateField}.exact must be a boolean`);
        }
        break;
      case "label":
        assertString(candidate.label, `${candidateField}.label`);
        break;
      case "testId":
        assertString(candidate.id, `${candidateField}.id`);
        break;
      case "css":
        assertString(candidate.selector, `${candidateField}.selector`);
        break;
      case "xpath":
        assertString(candidate.expr, `${candidateField}.expr`);
        break;
    }
  }
}

function validatePageOpener(
  value: unknown,
  field: string,
): asserts value is Omit<ScriptPageTarget, "opener"> {
  if (!isRecord(value)) throw new Error(`${field} must be an object`);
  let signalCount = 0;
  if (value.urlPattern !== undefined) {
    assertString(value.urlPattern, `${field}.urlPattern`);
    signalCount += 1;
  }
  if (value.title !== undefined) {
    assertString(value.title, `${field}.title`);
    signalCount += 1;
  }
  if (signalCount === 0) {
    throw new Error(`${field} must contain at least one stable page signal`);
  }
}

function validatePageTarget(
  value: unknown,
  field: string,
): asserts value is ScriptPageTarget {
  if (!isRecord(value)) throw new Error(`${field} must be an object`);
  let signalCount = 0;
  if (value.urlPattern !== undefined) {
    assertString(value.urlPattern, `${field}.urlPattern`);
    signalCount += 1;
  }
  if (value.title !== undefined) {
    assertString(value.title, `${field}.title`);
    signalCount += 1;
  }
  if (value.opener !== undefined) {
    validatePageOpener(value.opener, `${field}.opener`);
    signalCount += 1;
  }
  if (signalCount === 0) {
    throw new Error(`${field} must contain at least one stable page signal`);
  }
}

function validateFrameTarget(
  value: unknown,
  field: string,
): asserts value is ScriptFrameTarget {
  if (!isRecord(value)) throw new Error(`${field} must be an object`);
  let signalCount = 0;
  if (value.name !== undefined) {
    assertString(value.name, `${field}.name`);
    signalCount += 1;
  }
  if (value.urlPattern !== undefined) {
    assertString(value.urlPattern, `${field}.urlPattern`);
    signalCount += 1;
  }
  if (value.element !== undefined) {
    validateTarget(value.element, `${field}.element`);
    signalCount += 1;
  }
  if (signalCount === 0) {
    throw new Error(`${field} must contain a name, URL pattern, or element candidate`);
  }
}

function validateContext(
  value: unknown,
  field: string,
): asserts value is ScriptContext {
  if (!isRecord(value)) throw new Error(`${field} must be an object`);
  if (value.page !== undefined) validatePageTarget(value.page, `${field}.page`);
  if (value.frame !== undefined) validateFrameTarget(value.frame, `${field}.frame`);
}

function validateValue(value: unknown, inputs: ScriptInput[], field: string): asserts value is ScriptValue {
  if (!isRecord(value) || (value.kind !== "literal" && value.kind !== "input")) {
    throw new Error(`${field} must be a literal or input reference`);
  }
  if (value.kind === "literal") {
    assertString(value.value, `${field}.value`);
    return;
  }
  assertString(value.name, `${field}.name`);
  const input = inputs.find((candidate) => candidate.name === value.name);
  if (input === undefined) throw new Error(`${field} references unknown input ${value.name}`);
}

function validateAction(value: unknown, inputs: ScriptInput[], field: string): asserts value is ScriptAction {
  if (!isRecord(value) || typeof value.kind !== "string") throw new Error(`${field}.kind is required`);
  switch (value.kind) {
    case "navigate":
      assertString(value.url, `${field}.url`);
      return;
    case "click":
      validateTarget(value.target, `${field}.target`);
      return;
    case "type":
      validateTarget(value.target, `${field}.target`);
      validateValue(value.value, inputs, `${field}.value`);
      if (value.secret === true && value.value.kind !== "input") {
        throw new Error(`${field}.secret requires an input reference`);
      }
      return;
    case "select":
      validateTarget(value.target, `${field}.target`);
      if (!Array.isArray(value.values) || value.values.some((item) => typeof item !== "string")) {
        throw new Error(`${field}.values must be an array of strings`);
      }
      return;
    case "scroll":
      if (typeof value.dx !== "number" || typeof value.dy !== "number") throw new Error(`${field}.dx/dy must be numbers`);
      if (value.target !== undefined) validateTarget(value.target, `${field}.target`);
      return;
    case "press_key":
      assertString(value.key, `${field}.key`);
      return;
    case "key_sequence":
      if (!Array.isArray(value.keys) || value.keys.length === 0) {
        throw new Error(`${field}.keys must be a non-empty key sequence array`);
      }
      for (const [index, keyEvent] of value.keys.entries()) {
        if (typeof keyEvent === "string") {
          assertString(keyEvent, `${field}.keys[${index}]`);
          continue;
        }
        if (!isRecord(keyEvent)) {
          throw new Error(`${field}.keys[${index}] must be a string or key event object`);
        }
        assertString(keyEvent.key, `${field}.keys[${index}].key`);
        if (
          keyEvent.event !== "down" &&
          keyEvent.event !== "up" &&
          keyEvent.event !== "press"
        ) {
          throw new Error(`${field}.keys[${index}].event is invalid`);
        }
      }
      return;
    case "wait_page":
      validatePageTarget(value.target, `${field}.target`);
      if (
        value.timeoutMs !== undefined &&
        (typeof value.timeoutMs !== "number" ||
          !Number.isInteger(value.timeoutMs) ||
          value.timeoutMs <= 0)
      ) {
        throw new Error(`${field}.timeoutMs must be a positive integer`);
      }
      return;
    case "switch_page":
    case "close_page":
      validatePageTarget(value.target, `${field}.target`);
      return;
    case "wait":
      if (!isRecord(value.condition) || (value.condition.type !== "text" && value.condition.type !== "url")) {
        throw new Error(`${field}.condition is invalid`);
      }
      assertString(value.condition.text ?? value.condition.url, `${field}.condition.value`);
      return;
    case "assert":
      if (!isRecord(value.assertion) || (value.assertion.kind !== "url" && value.assertion.kind !== "text")) {
        throw new Error(`${field}.assertion is invalid`);
      }
      if (value.assertion.kind === "url") {
        assertString(value.assertion.expected, `${field}.assertion.expected`);
      } else {
        validateTarget(value.assertion.target, `${field}.assertion.target`);
        assertString(value.assertion.expected, `${field}.assertion.expected`);
      }
      return;
    case "hover":
      validateTarget(value.target, `${field}.target`);
      return;
    case "toggle":
      validateTarget(value.target, `${field}.target`);
      if (typeof value.checked !== "boolean") {
        throw new Error(`${field}.checked must be a boolean`);
      }
      if (value.force !== undefined && typeof value.force !== "boolean") {
        throw new Error(`${field}.force must be a boolean`);
      }
      return;
    case "scroll_until_visible":
      validateTarget(value.target, `${field}.target`);
      if (
        typeof value.maxScrolls !== "number" ||
        !Number.isInteger(value.maxScrolls) ||
        value.maxScrolls <= 0
      ) {
        throw new Error(`${field}.maxScrolls must be a positive integer`);
      }
      if (typeof value.stepY !== "number") {
        throw new Error(`${field}.stepY must be a number`);
      }
      return;
    case "upload":
      validateTarget(value.target, `${field}.target`);
      if (
        typeof value.filePath !== "string" &&
        !(Array.isArray(value.filePath) && value.filePath.every((item) => typeof item === "string"))
      ) {
        throw new Error(`${field}.filePath must be a string or an array of strings`);
      }
      return;
    case "download":
      validateTarget(value.target, `${field}.target`);
      if (value.suggestedName !== undefined) {
        assertString(value.suggestedName, `${field}.suggestedName`);
      }
      return;
    case "drag":
      validateTarget(value.source, `${field}.source`);
      validateTarget(value.target, `${field}.target`);
      return;
    case "navigation_history":
      if (value.direction !== "back" && value.direction !== "forward" && value.direction !== "reload") {
        throw new Error(`${field}.direction must be one of back|forward|reload`);
      }
      return;
    default:
      throw new Error(`${field}.kind ${value.kind} is unsupported`);
  }
}

export function parseScript(value: unknown): AutomationScript {
  if (!isRecord(value)) throw new Error("script must be an object");
  if (value.schemaVersion !== "m2.v1") throw new Error("unsupported script schema version");
  assertString(value.id, "script.id");
  assertString(value.name, "script.name");
  if (value.source !== "manual-recording" && value.source !== "agent-trace" && value.source !== "ai-optimized") {
    throw new Error("script.source is invalid");
  }
  assertString(value.startUrl, "script.startUrl");
  if (!Array.isArray(value.inputs)) throw new Error("script.inputs must be an array");
  const inputs = value.inputs.map((input, index): ScriptInput => {
    if (!isRecord(input)) throw new Error(`script.inputs[${index}] must be an object`);
    assertString(input.name, `script.inputs[${index}].name`);
    if (typeof input.secret !== "boolean" || typeof input.required !== "boolean") throw new Error(`script.inputs[${index}] secret/required must be boolean`);
    const result: ScriptInput = { name: input.name, secret: input.secret, required: input.required };
    if (typeof input.description === "string") result.description = input.description;
    return result;
  });
  if (!Array.isArray(value.steps)) throw new Error("script.steps must be an array");
  const steps = value.steps.map((step, index): ScriptStep => {
    if (!isRecord(step)) throw new Error(`script.steps[${index}] must be an object`);
    assertString(step.id, `script.steps[${index}].id`);
    validateAction(step.action, inputs, `script.steps[${index}].action`);
    const result: ScriptStep = { id: step.id, action: step.action };
    if (step.context !== undefined) {
      validateContext(step.context, `script.steps[${index}].context`);
      result.context = step.context;
    }
    if (typeof step.warning === "string") result.warning = step.warning;
    return result;
  });
  if (!isRecord(value.metadata) || !Array.isArray(value.metadata.warnings) || value.metadata.warnings.some((warning) => typeof warning !== "string")) {
    throw new Error("script.metadata.warnings must be an array of strings");
  }
  const metadata: AutomationScript["metadata"] = { warnings: value.metadata.warnings };
  if (typeof value.metadata.parentScriptId === "string") metadata.parentScriptId = value.metadata.parentScriptId;
  if (typeof value.metadata.createdAt === "string") metadata.createdAt = value.metadata.createdAt;
  if (isRecord(value.metadata.diff)) {
    const diff = value.metadata.diff;
    if (typeof diff.fromScriptId !== "string" || typeof diff.toScriptId !== "string") {
      throw new Error("script.metadata.diff.fromScriptId/toScriptId must be strings");
    }
    const summary = Array.isArray(diff.summary)
      ? diff.summary.filter((item): item is string => typeof item === "string")
      : [];
    metadata.diff = { fromScriptId: diff.fromScriptId, toScriptId: diff.toScriptId, summary };
  }
  return {
    schemaVersion: "m2.v1",
    id: value.id,
    name: value.name,
    source: value.source,
    startUrl: value.startUrl,
    inputs,
    steps,
    metadata,
  };
}

export function serializeScript(script: AutomationScript): string {
  return JSON.stringify(parseScript(script), null, 2);
}
