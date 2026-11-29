import assert from "node:assert/strict";
import { test } from "node:test";
import { codingText, watchCodingLocale } from "../src/i18n.ts";

const documentWithLanguage = (lang?: string) => ({ documentElement: { lang } }) as Pick<Document, "documentElement">;

test("coding UI language is scoped to the owning document and preserves literal output", () => {
  const french = documentWithLanguage("fr-FR");
  const english = documentWithLanguage("en");
  assert.equal(codingText("Tests passed", french), "Tests réussis");
  assert.equal(codingText("Tests passed", english), "Tests passed");
  assert.equal(codingText("Submitted code", french), "Code envoyé");
  assert.equal(codingText("Tests passed", documentWithLanguage()), "Tests passed");
  const output = 'printf("Tests passed"); // learner code';
  assert.equal(codingText(output, french), output);
  assert.equal(codingText("Unknown provider diagnostic", french), "Unknown provider diagnostic");
  assert.equal(codingText("Could not launch test process: ENOENT /path/to/compiler", french), "Impossible de lancer les tests : ENOENT /path/to/compiler");
});

test("locale refresh updates owned labels until mount cleanup, without owning editor state", () => {
  const target = new EventTarget();
  const document = { defaultView: target } as unknown as Pick<Document, "defaultView">;
  let label = "Tests passed";
  const draft = { code: "int main() { return 0; }", cursor: 12 };
  let refreshes = 0;
  const stop = watchCodingLocale(document, () => { label = "Tests réussis"; refreshes++; });
  target.dispatchEvent(new Event("lh:locale-changed"));
  assert.equal(label, "Tests réussis");
  assert.deepEqual(draft, { code: "int main() { return 0; }", cursor: 12 });
  stop(); target.dispatchEvent(new Event("lh:locale-changed"));
  assert.equal(refreshes, 1);
});
