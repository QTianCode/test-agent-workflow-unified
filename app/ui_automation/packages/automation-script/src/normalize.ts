import type {
  AutomationScript,
  ScriptAction,
  ScriptContext,
  ScriptInput,
  ScriptLocatorCandidate,
  ScriptStep,
  ScriptTarget,
} from "./script.js";
import type { ScriptFrameTarget, ScriptPageTarget } from "./page-context.js";
import type {
  ElementFingerprint,
  RawEventContext,
  RawRecording,
  RawValue,
} from "./raw-recording.js";

export interface NormalizeResult {
  script: AutomationScript;
  warnings: string[];
}

const SCROLL_COALESCE_WINDOW_MS = 500;

interface PendingInput {
  seq: number;
  contextKey: string;
  context?: ScriptContext;
  target: ElementFingerprint;
  scriptTarget: ScriptTarget;
  value: RawValue;
}

interface PendingKeys {
  seq: number;
  contextKey: string;
  context?: ScriptContext;
  keys: Array<{ key: string; event: "down" | "up" | "press" }>;
}

interface PendingScroll {
  seq: number;
  contextKey: string;
  context?: ScriptContext;
  target?: ScriptTarget;
  targetKey: string;
  dx: number;
  dy: number;
  directionX: -1 | 0 | 1;
  directionY: -1 | 0 | 1;
  lastTimestampMs?: number;
}

function clean(value: string | undefined): string | undefined {
  const cleaned = value?.trim().replace(/\s+/g, " ");
  return cleaned === "" ? undefined : cleaned;
}

function inferredRole(target: ElementFingerprint): string | undefined {
  if (target.role !== undefined) return clean(target.role);
  if (target.tag === "button") return "button";
  if (target.tag === "textarea") return "textbox";
  if (target.tag === "select") return "combobox";
  if (target.tag === "input" && target.type !== "checkbox" && target.type !== "radio") return "textbox";
  return undefined;
}

function targetKey(target: ElementFingerprint): string {
  return [
    target.tag,
    target.type,
    target.role,
    target.id,
    target.name,
    target.placeholder,
    target.ariaLabel,
    target.title,
    target.dataTestId,
    target.label,
    target.text,
  ].map((part) => part ?? "").join("|");
}

function toTarget(target: ElementFingerprint): ScriptTarget | undefined {
  const candidates: ScriptLocatorCandidate[] = [];
  const dataTestId = clean(target.dataTestId);
  const label = clean(target.label);
  const role = inferredRole(target);
  const roleName = clean(target.ariaLabel) ?? label ?? clean(target.text);
  const text = clean(target.text);
  const id = clean(target.id);
  const title = clean(target.title);

  if (dataTestId !== undefined) candidates.push({ kind: "testId", id: dataTestId });
  if (label !== undefined) candidates.push({ kind: "label", label });
  if (role !== undefined) {
    const candidate: ScriptLocatorCandidate = { kind: "role", role };
    if (roleName !== undefined) candidate.name = roleName;
    candidates.push(candidate);
  }
  if (text !== undefined) candidates.push({ kind: "text", text, exact: true });
  if (id !== undefined) candidates.push({ kind: "css", selector: `#${id}` });
  if (title !== undefined) candidates.push({ kind: "css", selector: `${target.tag}[title=${JSON.stringify(title)}]` });

  if (candidates.length === 0) {
    return undefined;
  }
  const result: ScriptTarget = { candidates };
  const fingerprint: NonNullable<ScriptTarget["fingerprint"]> = { tag: target.tag };
  for (const [key, value] of Object.entries({
    type: target.type,
    id: target.id,
    name: target.name,
    placeholder: target.placeholder,
    ariaLabel: target.ariaLabel,
    text: target.text,
  })) {
    const cleaned = clean(value);
    if (cleaned !== undefined) fingerprint[key as keyof typeof fingerprint] = cleaned;
  }
  result.fingerprint = fingerprint;
  return result;
}

function sanitizeFrameUrl(value: string | undefined): string | undefined {
  const cleaned = clean(value);
  if (cleaned === undefined) return undefined;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(cleaned)?.[1]?.toLowerCase();
  if (scheme !== undefined && scheme !== "http" && scheme !== "https") return undefined;
  try {
    if (scheme === "http" || scheme === "https" || cleaned.startsWith("//")) {
      const parsed = new URL(cleaned, "https://recording.invalid");
      return `${parsed.origin}${parsed.pathname}`;
    }
    return clean(new URL(cleaned, "https://recording.invalid").pathname);
  } catch {
    if (scheme !== undefined || cleaned.startsWith("//")) return undefined;
    return clean(cleaned.split(/[?#]/, 1)[0]);
  }
}

function rawContext(event: { pageId: string } | { context: RawEventContext }): RawEventContext {
  return "context" in event ? event.context : { pageId: event.pageId };
}

function contextKey(context: RawEventContext): string {
  const frame = context.frame;
  return [
    context.pageId,
    frame?.name ?? "",
    sanitizeFrameUrl(frame?.url) ?? "",
    frame?.element === undefined ? "" : targetKey(frame.element),
  ].join("|");
}

type ContextResult =
  | { status: "none" }
  | { status: "stable"; context: ScriptContext }
  | { status: "unstable" };

function resolveContext(context: RawEventContext): ContextResult {
  if (context.frame === undefined) return { status: "none" };
  const hasName = Object.prototype.hasOwnProperty.call(context.frame, "name");
  const hasUrl = Object.prototype.hasOwnProperty.call(context.frame, "url");
  const hasElement = Object.prototype.hasOwnProperty.call(context.frame, "element");
  const name = hasName ? clean(context.frame.name) : undefined;
  const urlPattern = hasUrl ? sanitizeFrameUrl(context.frame.url) : undefined;
  const element = hasElement && context.frame.element !== undefined
    ? toTarget(context.frame.element)
    : undefined;
  if (
    (!hasName && !hasUrl && !hasElement) ||
    (hasName && name === undefined) ||
    (hasUrl && urlPattern === undefined) ||
    (hasElement && element === undefined)
  ) {
    return { status: "unstable" };
  }
  let frame: ScriptFrameTarget;
  if (name !== undefined) {
    frame = {
      name,
      ...(urlPattern === undefined ? {} : { urlPattern }),
      ...(element === undefined ? {} : { element }),
    };
  } else if (urlPattern !== undefined) {
    frame = {
      urlPattern,
      ...(element === undefined ? {} : { element }),
    };
  } else {
    frame = { element: element! };
  }
  return { status: "stable", context: { frame } };
}

function withPageContext(pageId: string, result: ContextResult, pageTargets: Map<string, ScriptPageTarget>): ContextResult {
  const page = pageTargets.get(pageId);
  if (page === undefined) return result;
  if (result.status === "unstable") return result;
  return result.status === "stable"
    ? { status: "stable", context: { page, ...(result.context.frame === undefined ? {} : { frame: result.context.frame }) } }
    : { status: "stable", context: { page } };
}

function inputName(target: ElementFingerprint, index: number): string {
  const base = clean(target.label) ?? clean(target.name) ?? clean(target.ariaLabel) ?? "secret";
  const normalized = base?.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "secret";
  return `${normalized}_${index}`;
}

function toTypeAction(target: ElementFingerprint, scriptTarget: ScriptTarget, value: RawValue, inputs: ScriptInput[]): ScriptAction {
  const secret = target.type === "password" || typeof value !== "string";
  let scriptValue: ScriptAction & { kind: "type" };
  if (secret) {
    const name = inputName(target, inputs.filter((input) => input.secret).length + 1);
    if (!inputs.some((input) => input.name === name)) inputs.push({ name, secret: true, required: true });
    scriptValue = {
      kind: "type",
      target: scriptTarget,
      value: { kind: "input", name, secret: true },
      secret: true,
    };
  } else {
    scriptValue = { kind: "type", target: scriptTarget, value: { kind: "literal", value } };
  }
  return scriptValue;
}

function pushStep(steps: ScriptStep[], action: ScriptAction, context?: ScriptContext): void {
  steps.push({
    id: `step-${steps.length + 1}`,
    action,
    ...(context === undefined ? {} : { context }),
  });
}

function timestampMs(timestamp: string | undefined): number | undefined {
  if (timestamp === undefined) return undefined;
  const parsed = Date.parse(timestamp);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function direction(value: number): -1 | 0 | 1 {
  return value === 0 ? 0 : value > 0 ? 1 : -1;
}

function reversesDirection(current: -1 | 0 | 1, next: number): boolean {
  const nextDirection = direction(next);
  return current !== 0 && nextDirection !== 0 && current !== nextDirection;
}

function eventWarning(event: { seq: number; type: string }, reason: string): string {
  return `event seq ${event.seq} ${event.type} omitted: ${reason}`;
}

export function normalizeRecording(recording: RawRecording): NormalizeResult {
  const warnings: string[] = [];
  const inputs: ScriptInput[] = [];
  const steps: ScriptStep[] = [];
  const pageTargets = new Map<string, ScriptPageTarget>();
  let pendingInput: PendingInput | undefined;
  let pendingKeys: PendingKeys | undefined;
  let pendingScroll: PendingScroll | undefined;

  const flushInput = (): void => {
    if (pendingInput === undefined) return;
    pushStep(
      steps,
      toTypeAction(pendingInput.target, pendingInput.scriptTarget, pendingInput.value, inputs),
      pendingInput.context,
    );
    pendingInput = undefined;
  };
  const flushKeys = (): void => {
    if (pendingKeys === undefined) return;
    pushStep(
      steps,
      { kind: "key_sequence", keys: pendingKeys.keys },
      pendingKeys.context,
    );
    pendingKeys = undefined;
  };
  const flushScroll = (): void => {
    if (pendingScroll === undefined) return;
    pushStep(
      steps,
      {
        kind: "scroll",
        dx: pendingScroll.dx,
        dy: pendingScroll.dy,
        ...(pendingScroll.target === undefined ? {} : { target: pendingScroll.target }),
      },
      pendingScroll.context,
    );
    pendingScroll = undefined;
  };
  const flushAll = (): void => {
    const pending = [
      pendingInput === undefined ? undefined : { seq: pendingInput.seq, flush: flushInput },
      pendingKeys === undefined ? undefined : { seq: pendingKeys.seq, flush: flushKeys },
      pendingScroll === undefined ? undefined : { seq: pendingScroll.seq, flush: flushScroll },
    ].filter((item): item is { seq: number; flush: () => void } => item !== undefined)
      .sort((left, right) => left.seq - right.seq);
    for (const item of pending) item.flush();
  };

  const events = [...recording.events].sort((left, right) => left.seq - right.seq);
  const initialPageUrl = sanitizeFrameUrl(recording.startUrl);
  const initialPageEvent = events.find((event) => event.type !== "page-open" && event.type !== "page-switch" && event.type !== "page-close");
  const initialPageId = initialPageEvent === undefined ? undefined : rawContext(initialPageEvent).pageId;
  if (initialPageId !== undefined && initialPageUrl !== undefined) {
    pageTargets.set(initialPageId, { urlPattern: initialPageUrl });
  }
  for (const event of events) {
    if (event.type === "navigate") {
      const urlPattern = sanitizeFrameUrl(event.url);
      const pageId = rawContext(event).pageId;
      const title = "title" in event ? event.title : undefined;
      if (urlPattern !== undefined) pageTargets.set(pageId, { urlPattern, ...(title === undefined ? {} : { title }) });
    } else if (event.type === "page-open" || event.type === "page-switch" || event.type === "page-close") {
      if ("page" in event) pageTargets.set(rawContext(event).pageId, event.page);
    }
    if (event.type === "input") {
      flushKeys();
      flushScroll();
      const raw = rawContext(event);
      const resolvedContext = withPageContext(raw.pageId, resolveContext(raw), pageTargets);
      if (resolvedContext.status === "unstable") {
        flushInput();
        warnings.push(eventWarning(event, "frame context has no stable signal"));
        continue;
      }
      const scriptTarget = toTarget(event.target);
      if (scriptTarget === undefined) {
        flushInput();
        warnings.push(eventWarning(event, "target has no stable locator candidate"));
        continue;
      }
      const key = contextKey(raw);
      if (pendingInput !== undefined && (pendingInput.contextKey !== key || targetKey(pendingInput.target) !== targetKey(event.target))) {
        flushInput();
      }
      pendingInput = {
        seq: pendingInput?.seq ?? event.seq,
        contextKey: key,
        ...(resolvedContext.status === "stable" ? { context: resolvedContext.context } : {}),
        target: event.target,
        scriptTarget,
        value: event.value,
      };
      continue;
    }

    if (event.type === "change") {
      flushKeys();
      flushScroll();
      const raw = rawContext(event);
      const resolvedContext = withPageContext(raw.pageId, resolveContext(raw), pageTargets);
      if (resolvedContext.status === "unstable") {
        flushInput();
        warnings.push(eventWarning(event, "frame context has no stable signal"));
        continue;
      }
      const scriptTarget = toTarget(event.target);
      if (scriptTarget === undefined) {
        flushInput();
        warnings.push(eventWarning(event, "target has no stable locator candidate"));
        continue;
      }
      const key = contextKey(raw);
      if (pendingInput !== undefined && pendingInput.contextKey === key && targetKey(pendingInput.target) === targetKey(event.target)) {
        pendingInput.value = event.value;
        flushInput();
      } else {
        flushInput();
        pushStep(
          steps,
          toTypeAction(event.target, scriptTarget, event.value, inputs),
          resolvedContext.status === "stable" ? resolvedContext.context : undefined,
        );
      }
      continue;
    }

    if (event.type === "key") {
      flushInput();
      flushScroll();
      const raw = rawContext(event);
      const resolvedContext = withPageContext(raw.pageId, resolveContext(raw), pageTargets);
      if (resolvedContext.status === "unstable") {
        flushKeys();
        warnings.push(eventWarning(event, "frame context has no stable signal"));
        continue;
      }
      const key = contextKey(raw);
      if (pendingKeys !== undefined && pendingKeys.contextKey !== key) flushKeys();
      if (pendingKeys === undefined) {
        pendingKeys = {
          seq: event.seq,
          contextKey: key,
          ...(resolvedContext.status === "stable" ? { context: resolvedContext.context } : {}),
          keys: [],
        };
      }
      pendingKeys.keys.push({ key: event.key, event: event.event });
      continue;
    }

    if (event.type === "scroll") {
      flushInput();
      flushKeys();
      const raw = rawContext(event);
      const resolvedContext = withPageContext(raw.pageId, resolveContext(raw), pageTargets);
      if (resolvedContext.status === "unstable") {
        flushScroll();
        warnings.push(eventWarning(event, "frame context has no stable signal"));
        continue;
      }
      const scriptTarget = event.target === undefined ? undefined : toTarget(event.target);
      if (event.target !== undefined && scriptTarget === undefined) {
        flushScroll();
        warnings.push(eventWarning(event, "target has no stable locator candidate"));
        continue;
      }
      const key = contextKey(raw);
      const scrollTargetKey = event.target === undefined ? "viewport" : targetKey(event.target);
      const currentTimestampMs = timestampMs(event.timestamp);
      const outsideWindow = pendingScroll?.lastTimestampMs !== undefined &&
        currentTimestampMs !== undefined &&
        currentTimestampMs - pendingScroll.lastTimestampMs > SCROLL_COALESCE_WINDOW_MS;
      const directionChanged = pendingScroll !== undefined && (
        reversesDirection(pendingScroll.directionX, event.dx) ||
        reversesDirection(pendingScroll.directionY, event.dy)
      );
      if (pendingScroll !== undefined && (
        pendingScroll.contextKey !== key ||
        pendingScroll.targetKey !== scrollTargetKey ||
        outsideWindow ||
        directionChanged
      )) {
        flushScroll();
      }
      if (pendingScroll === undefined) {
        pendingScroll = {
          seq: event.seq,
          contextKey: key,
          ...(resolvedContext.status === "stable" ? { context: resolvedContext.context } : {}),
          ...(scriptTarget === undefined ? {} : { target: scriptTarget }),
          targetKey: scrollTargetKey,
          dx: 0,
          dy: 0,
          directionX: direction(event.dx),
          directionY: direction(event.dy),
          ...(currentTimestampMs === undefined ? {} : { lastTimestampMs: currentTimestampMs }),
        };
      }
      pendingScroll.dx += event.dx;
      pendingScroll.dy += event.dy;
      if (pendingScroll.directionX === 0) pendingScroll.directionX = direction(event.dx);
      if (pendingScroll.directionY === 0) pendingScroll.directionY = direction(event.dy);
      if (currentTimestampMs === undefined) {
        delete pendingScroll.lastTimestampMs;
      } else {
        pendingScroll.lastTimestampMs = currentTimestampMs;
      }
      continue;
    }

    flushAll();
    const raw = rawContext(event);
    const resolvedContext = withPageContext(raw.pageId, resolveContext(raw), pageTargets);
    if (resolvedContext.status === "unstable") {
      warnings.push(eventWarning(event, "frame context has no stable signal"));
      continue;
    }
    const context = resolvedContext.status === "stable" ? resolvedContext.context : undefined;
    if (event.type === "click") {
      const target = toTarget(event.target);
      if (target === undefined) {
        warnings.push(eventWarning(event, "target has no stable locator candidate"));
      } else {
        pushStep(steps, { kind: "click", target }, context);
      }
    } else if (event.type === "navigate") {
      pushStep(steps, { kind: "navigate", url: event.url, waitUntil: "domcontentloaded" }, context);
    } else if (event.type === "page-open" || event.type === "page-switch" || event.type === "page-close") {
      const target = "page" in event
        ? event.page
        : clean(event.url) === undefined
          ? undefined
          : { urlPattern: clean(event.url)! };
      if (target === undefined) {
        warnings.push(`event ${event.type} has no stable page target`);
      } else {
        const kind = event.type === "page-open"
          ? "wait_page"
          : event.type === "page-switch"
            ? "switch_page"
            : "close_page";
        pushStep(steps, { kind, target });
      }
    } else {
      warnings.push(`event ${event.type} is captured but not yet replayable`);
    }
  }
  flushAll();

  const script: AutomationScript = {
    schemaVersion: "m2.v1",
    id: `${recording.id}-script`,
    name: recording.name,
    source: "manual-recording",
    startUrl: recording.startUrl,
    inputs,
    steps,
    metadata: { warnings },
  };
  return { script, warnings };
}
