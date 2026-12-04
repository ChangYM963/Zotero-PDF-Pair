export const reasoningChoices = [
  ["default", "接口默认"],
  ["none", "关闭（none）"],
  ["minimal", "极低（minimal）"],
  ["low", "低（low）"],
  ["medium", "中（medium）"],
  ["high", "高（high）"],
  ["xhigh", "很高（xhigh）"],
  ["max", "最高（max）"],
] as const;

export function validateReasoningEffort(value: string) {
  if (!reasoningChoices.some(([effort]) => effort === value))
    throw Error("请选择有效的推理强度。");
}

export function fullTextReasoningEffort(extra?: Record<string, unknown>) {
  const enabled = ["true", "1", "yes", "on"].includes(
    String(extra?.openai_send_reasoning_effort).toLowerCase(),
  );
  return enabled && typeof extra?.openai_reasoning_effort === "string"
    ? extra.openai_reasoning_effort
    : "default";
}
