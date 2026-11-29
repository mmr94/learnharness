import test from "node:test";
import assert from "node:assert/strict";
import { onRichLocaleChange, richError, richText } from "../src/i18n.ts";

test("only plugin-owned messages are localized; source and compiler diagnostics stay byte-for-byte intact", () => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, "document");
  const document = { documentElement: { lang: "fr-FR" } };
  Object.defineProperty(globalThis, "document", { configurable: true, value: document });
  try {
    assert.equal(richText("Technical diagrams"), "Schémas techniques");
    assert.equal(richText("tikz source exceeds the 32 KiB limit."), "La source tikz dépasse la limite de 32 Kio.");
    assert.equal(richText("Empty abc source."), "La source abc est vide.");
    assert.equal(richText("TeX rendering exceeded 1.5 seconds."), "Le rendu TeX a dépassé 1,5 secondes.");
    for (const source of ["\\draw (0,0)--(1,1);", "CC(=O)O", "TeX compilation failed: Undefined control sequence. Line 4: \\unknown"]) {
      assert.equal(richText(source), source);
    }
    const original = new Error("The TeX worker failed.");
    const translated = richError(original) as Error;
    assert.equal(translated.message, "Le moteur TeX a échoué.");
    assert.equal(translated.cause, original);
    const diagnostic = new Error("! Undefined control sequence. \\unknown");
    assert.equal(richError(diagnostic), diagnostic);
    const aborted = new DOMException("Rendering cancelled.", "AbortError");
    assert.equal(richError(aborted), aborted);
    document.documentElement.lang = "en";
    assert.equal(richText("Technical diagrams"), "Technical diagrams");
    document.documentElement.lang = "de";
    assert.equal(richText("Technical diagrams"), "Technical diagrams");
  } finally {
    if (saved) Object.defineProperty(globalThis, "document", saved);
    else Reflect.deleteProperty(globalThis, "document");
  }
});

test("locale bindings update only admitted labels and stop on cleanup or cancellation", () => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, "window");
  const target = new EventTarget();
  Object.defineProperty(globalThis, "window", { configurable: true, value: target });
  try {
    const controller = new AbortController();
    let updates = 0;
    const stop = onRichLocaleChange(() => updates++, controller.signal);
    target.dispatchEvent(new Event("lh:locale-changed"));
    assert.equal(updates, 1);
    controller.abort();
    target.dispatchEvent(new Event("lh:locale-changed"));
    assert.equal(updates, 1);
    stop();
    const stopped = onRichLocaleChange(() => updates++);
    stopped(); stopped();
    target.dispatchEvent(new Event("lh:locale-changed"));
    assert.equal(updates, 1);
    onRichLocaleChange(() => updates++, controller.signal);
    target.dispatchEvent(new Event("lh:locale-changed"));
    assert.equal(updates, 1);
  } finally {
    if (saved) Object.defineProperty(globalThis, "window", saved);
    else Reflect.deleteProperty(globalThis, "window");
  }
});
