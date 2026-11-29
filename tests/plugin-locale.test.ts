import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHTML } from "linkedom";
import { mountDisclosure } from "../plugins/coding-questions/src/disclosure.ts";
import { mountTestResult } from "../plugins/coding-questions/src/result-view.ts";

test("coding disclosure changes only owned UI labels across locale changes and keeps revealed content", () => {
  const { document, window } = parseHTML("<html><body><div id='root'></div></body></html>");
  document.documentElement.lang = "fr";
  const root = document.getElementById("root") as unknown as HTMLElement;
  const scope = new AbortController();
  const code = document.createElement("code");
  code.textContent = 'printf("Tests passed");';
  let renderCount = 0;
  const dispose = mountDisclosure(root, "test-output", "Test output", scope.signal, body => {
    renderCount++; body.append(code as unknown as HTMLElement);
  });
  const button = root.querySelector("button")!;
  assert.equal(button.textContent, "Résultats des tests");
  button.dispatchEvent(new window.Event("click"));
  assert.equal(button.textContent, "Masquer les résultats des tests");
  assert.equal(button.getAttribute("aria-expanded"), "true");
  const revealed = root.querySelector("code");

  document.documentElement.lang = "en";
  window.dispatchEvent(new window.Event("lh:locale-changed"));
  assert.equal(button.textContent, "Hide test output");
  assert.equal(root.querySelector("code"), revealed);
  assert.equal(code.textContent, 'printf("Tests passed");');
  assert.equal(renderCount, 1, "changing language must not replay result rendering or processing");

  scope.abort();
  assert.equal(root.children.length, 0);
  document.documentElement.lang = "fr";
  window.dispatchEvent(new window.Event("lh:locale-changed"));
  assert.equal(root.children.length, 0, "disposed labels stay disposed");
  dispose();
});

test("test badges and notices relabel without rewriting captured program output", () => {
  const { document, window } = parseHTML("<html><body><div id='root'></div></body></html>");
  document.documentElement.lang = "fr";
  const root = document.getElementById("root") as unknown as HTMLElement;
  const scope = new AbortController();
  let badgeText = "", disposedBadges = 0;
  const ui = {
    mountBadge(_container: HTMLElement, props: { text: string }) {
      badgeText = props.text;
      return { update(next: { text?: string }) { if (next.text) badgeText = next.text; }, dispose() { disposedBadges++; } };
    },
  };
  const output = "Tests passed\nRésultat utilisateur\n";
  const dispose = mountTestResult(root, ui, {
    status: "passed", exitCode: 0, stdout: output, stderr: "", stdoutTruncated: true, stderrTruncated: false,
  }, scope.signal);
  assert.equal(badgeText, "Tests réussis");
  root.querySelector("button")!.dispatchEvent(new window.Event("click"));
  const pre = root.querySelector("pre")!;
  assert.equal(pre.textContent, output);
  assert.match(root.textContent ?? "", /sortie standard a été limitée à 64 Kio/);
  document.documentElement.lang = "en";
  window.dispatchEvent(new window.Event("lh:locale-changed"));
  assert.equal(badgeText, "Tests passed");
  assert.equal(root.querySelector("pre"), pre);
  assert.equal(pre.textContent, output);
  assert.match(root.textContent ?? "", /Stdout truncated at 64 KiB/);
  dispose();
  assert.equal(disposedBadges, 1);
});
