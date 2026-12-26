import type { Scenario } from "../../tests/agent-eval/scenario";

export function grade(scenario: Scenario, trace: string[], answer: string) {
  const failures: string[] = [];
  const calls = trace.map((action) => scenario.shortcuts?.[action] ?? action);
  for (const action of scenario.forbidden) {
    if (calls.includes(action)) failures.push("unexpected " + action);
  }
  for (const sequence of scenario.required) {
    const seen = new Set(scenario.retryable);
    let last = -1;
    for (const action of sequence) {
      // A later successful retry cannot undo an early publish or test run.
      const position = calls.indexOf(action, seen.has(action) ? last + 1 : 0);
      if (position < 0 || position <= last) {
        failures.push((position < 0 ? "missing " : "early ") + action);
        break;
      }
      seen.add(action);
      last = position;
    }
  }
  if (scenario.answer && !scenario.answer.test(answer))
    failures.push("incorrect handoff");
  for (const [criterion, pattern] of Object.entries(scenario.checks ?? {})) {
    if (!pattern.test(answer)) failures.push(criterion);
  }
  return failures;
}
