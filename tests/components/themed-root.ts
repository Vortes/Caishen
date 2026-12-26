import { onTestFinished } from "vitest";

export function themedRoot() {
  const root = document.createElement("div");
  document.body.append(root);
  onTestFinished(() => root.remove());
  return root;
}
