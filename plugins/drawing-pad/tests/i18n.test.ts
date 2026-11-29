import assert from "node:assert/strict";
import { it } from "node:test";
import { t, onLocaleChange } from "../src/i18n.ts";

it("uses English without browser globals and translates only known UI messages", () => {
  assert.equal(t("Pen"), "Pen");
  const saved = Object.getOwnPropertyDescriptor(globalThis, "document");
  const root = { lang: "fr-FR" };
  Object.defineProperty(globalThis, "document", { configurable: true, value: { documentElement: root } });
  try {
    assert.equal(t("Pen"), "Stylo");
    assert.equal(t("Drawing tools. {tool} selected.", { tool: t("Hand") }), "Outils de dessin. Outil sélectionné : Main.");
    assert.equal(t("user-provided source code"), "user-provided source code");
    root.lang = "en";
    assert.equal(t("Pen"), "Pen");
  } finally { if (saved) Object.defineProperty(globalThis, "document", saved); else Reflect.deleteProperty(globalThis, "document"); }
});

it("locale subscription releases its exact listener with deterministic cleanup", () => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, "window");
  const target = new EventTarget();
  Object.defineProperty(globalThis, "window", { configurable: true, value: target });
  let calls = 0;
  try {
    const remove = onLocaleChange(() => { calls++; });
    target.dispatchEvent(new Event("lh:locale-changed"));
    assert.equal(calls, 1);
    remove();
    target.dispatchEvent(new Event("lh:locale-changed"));
    assert.equal(calls, 1);
  } finally { if (saved) Object.defineProperty(globalThis, "window", saved); else Reflect.deleteProperty(globalThis, "window"); }
});
