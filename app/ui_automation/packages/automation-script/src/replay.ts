import type { Locator } from "@ui-auto-agent/driver-contract";
import type { ScriptTarget, ScriptValue } from "./script.js";

export function getReplayCandidates(target: ScriptTarget): Locator[] {
  return target.candidates.map((candidate): Locator => {
    switch (candidate.kind) {
      case "role":
        return candidate.name === undefined
          ? { kind: "role", role: candidate.role }
          : { kind: "role", role: candidate.role, name: candidate.name };
      case "menuItem":
        return {
          kind: "menuItem",
          name: candidate.name,
          ...(candidate.exact === undefined ? {} : { exact: candidate.exact }),
          ...(candidate.menu === undefined ? {} : { menu: candidate.menu }),
        };
      case "text":
        return candidate.exact === undefined
          ? { kind: "text", text: candidate.text }
          : { kind: "text", text: candidate.text, exact: candidate.exact };
      case "label":
        return { kind: "label", label: candidate.label };
      case "testId":
        return { kind: "testId", id: candidate.id };
      case "css":
        return { kind: "css", selector: candidate.selector };
      case "xpath":
        return { kind: "xpath", expr: candidate.expr };
    }
  });
}

export function materializeScriptValue(value: ScriptValue, inputs: Record<string, string>): string {
  if (value.kind === "literal") return value.value;
  const resolved = inputs[value.name];
  if (resolved === undefined) throw new Error(`required input '${value.name}' is missing`);
  return resolved;
}
