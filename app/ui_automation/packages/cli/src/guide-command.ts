import type { HarnessFeatureMenu } from "@ui-auto-agent/harness";

export function renderFeatureMenu(menu: HarnessFeatureMenu, json: boolean): string {
  if (json) return `${JSON.stringify(menu, null, 2)}\n`;
  const lines = [menu.summary, "", "你可以选择："];
  menu.features.forEach((feature, index) => {
    lines.push(`${index + 1}. ${feature.title}${feature.recommended ? "（推荐）" : ""}`);
    lines.push(`   ${feature.description}`);
  });
  if (menu.features.length === 0) lines.push("暂无可执行功能，请先处理环境预检结果。");
  if (menu.vision.reminder !== undefined) {
    lines.push("", `视觉提醒：${menu.vision.reminder}`);
  }
  if (menu.limitations.length > 0) {
    lines.push("", "当前限制：", ...menu.limitations.map((item) => `- ${item}`));
  }
  lines.push("", "请选择要使用的功能。", "");
  return lines.join("\n");
}

export function runGuideCommand(menu: HarnessFeatureMenu, args: string[]): string {
  return renderFeatureMenu(menu, args.includes("--json"));
}
