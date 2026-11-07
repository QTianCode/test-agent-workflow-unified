import type {
  ActionReq,
  AssertionReq,
  FrameLocator,
  Locator,
} from "@ui-auto-agent/driver-contract";
import type {
  AutomationScript,
  ScriptAction,
  ScriptContext,
  ScriptInput,
  ScriptLocatorCandidate,
  ScriptTarget,
} from "./script.js";

export interface AgentTraceStep {
  ref: string;
  sessionId: string;
  tool: string;
  ok: boolean;
  durationMs: number;
  request?: ActionReq | AssertionReq;
}

export interface TraceCompileResult {
  script: AutomationScript;
  warnings: string[];
}

function locatorToTarget(locator: Locator, warnings: string[], stepRef: string): ScriptTarget | undefined {
  if (locator.kind === "ref" || locator.kind === "nl" || locator.kind === "coord" || locator.kind === "frame") {
    warnings.push(`${stepRef}: locator kind ${locator.kind} is not replay-stable`);
    return undefined;
  }
  const candidate: ScriptLocatorCandidate = locator.kind === "role"
    ? { kind: "role", role: locator.role, ...(locator.name === undefined ? {} : { name: locator.name }) }
    : locator.kind === "menuItem"
      ? {
          kind: "menuItem",
          name: locator.name,
          exact: locator.exact ?? true,
          ...(locator.menu === undefined ? {} : { menu: locator.menu }),
        }
    : locator.kind === "text"
      ? { kind: "text", text: locator.text, ...(locator.exact === undefined ? {} : { exact: locator.exact }) }
      : locator.kind === "label"
        ? { kind: "label", label: locator.label }
        : locator.kind === "testId"
          ? { kind: "testId", id: locator.id }
          : locator.kind === "css"
            ? { kind: "css", selector: locator.selector }
            : { kind: "xpath", expr: locator.expr };
  return { candidates: [candidate] };
}

interface CompiledLocator {
  target: ScriptTarget;
  context?: ScriptContext;
}

function compileLocator(locator: Locator, warnings: string[], stepRef: string): CompiledLocator | undefined {
  if (locator.kind !== "frame") {
    const target = locatorToTarget(locator, warnings, stepRef);
    return target === undefined ? undefined : { target };
  }
  const target = locatorToTarget(locator.locator, warnings, stepRef);
  if (target === undefined) return undefined;
  const frameTarget = frameSelectorToTarget(locator);
  return {
    target,
    context: { frame: { element: frameTarget } },
  };
}

function frameSelectorToTarget(locator: FrameLocator): ScriptTarget {
  return { candidates: [{ kind: "css", selector: locator.selector }] };
}

function inputName(inputs: ScriptInput[], base: string): string {
  const normalized = base.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "secret";
  const name = `${normalized}_${inputs.filter((input) => input.secret).length + 1}`;
  inputs.push({ name, secret: true, required: true });
  return name;
}

interface CompiledRequest {
  action: ScriptAction;
  context?: ScriptContext;
}

function requestToAction(request: ActionReq | AssertionReq, inputs: ScriptInput[], warnings: string[], stepRef: string): CompiledRequest | undefined {
  if ("expected" in request) {
    if (request.kind === "url" && typeof request.expected === "string") {
      return { action: { kind: "assert", assertion: { kind: "url", expected: request.expected } } };
    }
    if (request.kind === "text" && typeof request.expected === "string" && request.locator !== undefined) {
      const compiled = compileLocator(request.locator, warnings, stepRef);
      return compiled === undefined
        ? undefined
        : {
            action: { kind: "assert", assertion: { kind: "text", target: compiled.target, expected: request.expected } },
            ...(compiled.context === undefined ? {} : { context: compiled.context }),
          };
    }
    warnings.push(`${stepRef}: assertion kind ${request.kind} is not compiled`);
    return undefined;
  }
  switch (request.kind) {
    case "navigate":
      return { action: { kind: "navigate", url: request.url, ...(request.waitUntil === undefined ? {} : { waitUntil: request.waitUntil }) } };
    case "click": {
      const compiled = compileLocator(request.locator, warnings, stepRef);
      return compiled === undefined
        ? undefined
        : {
            action: { kind: "click", target: compiled.target, ...(request.button === undefined ? {} : { button: request.button }), ...(request.doubleClick === undefined ? {} : { doubleClick: request.doubleClick }) },
            ...(compiled.context === undefined ? {} : { context: compiled.context }),
          };
    }
    case "type": {
      const compiled = compileLocator(request.locator, warnings, stepRef);
      if (compiled === undefined) return undefined;
      const nestedLocator = request.locator.kind === "frame" ? request.locator.locator : request.locator;
      const label = nestedLocator.kind === "label" ? nestedLocator.label : nestedLocator.kind === "role" ? nestedLocator.name ?? "" : "";
      const secret = /password|token|secret|authorization/i.test(label) || request.text === "[redacted]";
      const value = secret
        ? { kind: "input" as const, name: inputName(inputs, label || "secret"), secret: true }
        : { kind: "literal" as const, value: request.text };
      return {
        action: { kind: "type", target: compiled.target, value, ...(secret ? { secret: true } : {}), ...(request.clearFirst === undefined ? {} : { clearFirst: request.clearFirst }) },
        ...(compiled.context === undefined ? {} : { context: compiled.context }),
      };
    }
    case "select": {
      const compiled = compileLocator(request.locator, warnings, stepRef);
      return compiled === undefined
        ? undefined
        : {
            action: { kind: "select", target: compiled.target, values: request.values },
            ...(compiled.context === undefined ? {} : { context: compiled.context }),
          };
    }
    case "scroll": {
      if (request.target.kind === "coord") {
        return { action: { kind: "scroll", dx: request.dx, dy: request.dy } };
      }
      const compiled = compileLocator(request.target, warnings, stepRef);
      return compiled === undefined
        ? undefined
        : {
            action: { kind: "scroll", dx: request.dx, dy: request.dy, target: compiled.target },
            ...(compiled.context === undefined ? {} : { context: compiled.context }),
          };
    }
    case "press_key":
      return { action: { kind: "press_key", key: request.key } };
    case "key_sequence":
      return { action: { kind: "key_sequence", keys: request.keys } };
    case "wait":
      if (request.condition.type === "text" || request.condition.type === "url") return { action: { kind: "wait", condition: request.condition } };
      warnings.push(`${stepRef}: locator-visible wait requires a stable checkpoint and was not compiled`);
      return undefined;
    case "hover": {
      const compiled = compileLocator(request.locator, warnings, stepRef);
      return compiled === undefined
        ? undefined
        : {
            action: { kind: "hover", target: compiled.target },
            ...(compiled.context === undefined ? {} : { context: compiled.context }),
          };
    }
    case "toggle": {
      const compiled = compileLocator(request.locator, warnings, stepRef);
      return compiled === undefined
        ? undefined
        : {
            action: {
              kind: "toggle",
              target: compiled.target,
              checked: request.checked,
              ...(request.force === undefined ? {} : { force: request.force }),
            },
            ...(compiled.context === undefined ? {} : { context: compiled.context }),
          };
    }
    case "scroll_until_visible": {
      const compiled = compileLocator(request.locator, warnings, stepRef);
      return compiled === undefined
        ? undefined
        : {
            action: { kind: "scroll_until_visible", target: compiled.target, maxScrolls: request.maxScrolls, stepY: request.stepY },
            ...(compiled.context === undefined ? {} : { context: compiled.context }),
          };
    }
    case "upload": {
      const compiled = compileLocator(request.locator, warnings, stepRef);
      return compiled === undefined
        ? undefined
        : {
            action: { kind: "upload", target: compiled.target, filePath: request.filePath },
            ...(compiled.context === undefined ? {} : { context: compiled.context }),
          };
    }
    case "download": {
      const compiled = compileLocator(request.locator, warnings, stepRef);
      return compiled === undefined
        ? undefined
        : {
            action: { kind: "download", target: compiled.target, ...(request.suggestedName === undefined ? {} : { suggestedName: request.suggestedName }) },
            ...(compiled.context === undefined ? {} : { context: compiled.context }),
          };
    }
    case "drag": {
      // DragAction 的两个 locator 理论上是非 frame，且 drag 无 frame 上下文语义，直接用 locatorToTarget。
      const source = locatorToTarget(request.source, warnings, stepRef);
      if (source === undefined) return undefined;
      const target = locatorToTarget(request.target, warnings, stepRef);
      if (target === undefined) return undefined;
      return { action: { kind: "drag", source, target } };
    }
    case "navigation_history":
      return { action: { kind: "navigation_history", direction: request.direction } };
    default:
      // 编译期已穷尽所有已知 kind；此分支保留用于运行时遇到新增/未知 kind 时的告警。
      warnings.push(`${stepRef}: request kind ${(request as ActionReq).kind} is not compiled`);
      return undefined;
  }
}

export function compileTrace(trace: AgentTraceStep[], name: string, startUrl: string): TraceCompileResult {
  const warnings: string[] = [];
  const inputs: ScriptInput[] = [];
  const steps: AutomationScript["steps"] = [];
  const sessionId = trace[0]?.sessionId ?? "unknown";
  for (const traceStep of trace) {
    if (!traceStep.ok) {
      warnings.push(`${traceStep.ref}: failed ${traceStep.tool} step was omitted`);
      continue;
    }
    if (traceStep.request === undefined) {
      warnings.push(`${traceStep.ref}: missing request payload`);
      continue;
    }
    const compiled = requestToAction(traceStep.request, inputs, warnings, traceStep.ref);
    if (compiled !== undefined) {
      steps.push({
        id: traceStep.ref,
        action: compiled.action,
        ...(compiled.context === undefined ? {} : { context: compiled.context }),
      });
    }
  }
  return {
    script: {
      schemaVersion: "m2.v1",
      id: `trace-${sessionId}`,
      name,
      source: "agent-trace",
      startUrl,
      inputs,
      steps,
      metadata: { warnings },
    },
    warnings,
  };
}
