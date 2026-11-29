/** Plugin-owned UI messages. Source notation, rendered labels authored by the
 * learner/model and compiler diagnostics deliberately remain untouched. */
const FRENCH: Readonly<Record<string, string>> = {
  "Chemical structures": "Structures chimiques",
  "Musical notation": "Notation musicale",
  "Technical diagrams": "Schémas techniques",
  "Use one SMILES molecule per block, without prose or reaction notation.": "Utilisez une seule molécule SMILES par bloc, sans texte ni notation de réaction.",
  "ABC requires X:, M:, L: and K: headers.": "La notation ABC exige les en-têtes X:, M:, L: et K:.",
  "Use one ABC tune per block.": "Utilisez un seul morceau ABC par bloc.",
  "ABC did not produce a score.": "La notation ABC n’a pas produit de partition.",
  "Unsupported code-block language.": "Langage de bloc de code non pris en charge.",
  "Rendered SVG exceeds the 2 MiB limit.": "Le SVG produit dépasse la limite de 2 Mio.",
  "SVG document declarations are not supported.": "Les déclarations de document SVG ne sont pas prises en charge.",
  "The renderer did not produce a valid SVG.": "Le moteur de rendu n’a pas produit de SVG valide.",
  "SVG dimensions are missing or invalid.": "Les dimensions du SVG sont absentes ou invalides.",
  "Cyclic SVG references are not supported.": "Les références SVG circulaires ne sont pas prises en charge.",
  "SVG references exceed the 2 MiB expanded output limit.": "Les références SVG développées dépassent la limite de 2 Mio.",
  "The TeX render queue is full (16 waiting jobs).": "La file de rendu TeX est pleine (16 tâches en attente).",
  "Invalid TeX worker result.": "Le résultat du moteur TeX est invalide.",
  "The TeX worker failed.": "Le moteur TeX a échoué.",
  "The TeX worker returned an unreadable result.": "Le moteur TeX a renvoyé un résultat illisible.",
  "Could not start TeX rendering.": "Impossible de démarrer le rendu TeX.",
  "TeX rendering failed.": "Le rendu TeX a échoué.",
  "TeX resources must be local plugin assets.": "Les ressources TeX doivent appartenir aux fichiers locaux de l’extension.",
  "Invalid Rich code blocks settings.": "Les réglages des blocs de code enrichis sont invalides.",
  "Unsupported Rich code blocks settings version; the saved file has not been changed.": "Cette version des réglages des blocs de code enrichis n’est pas prise en charge ; le fichier enregistré n’a pas été modifié.",
  "Unknown Rich code blocks settings fields.": "Les réglages des blocs de code enrichis contiennent des champs inconnus.",
  "A family and boolean enabled value are required.": "Une catégorie et un état d’activation booléen sont requis.",
  "A known family and boolean enabled value are required.": "Une catégorie connue et un état d’activation booléen sont requis.",
  "Rich code blocks is disabled.": "Les blocs de code enrichis sont désactivés.",
  "Settings revision limit reached.": "La limite de révision des réglages est atteinte.",
};

export function richText(message: string): string {
  if (typeof document === "undefined" || !/^fr(?:-|$)/i.test(document.documentElement.lang)) return message;
  if (Object.hasOwn(FRENCH, message)) return FRENCH[message]!;
  const timeout = /^TeX rendering exceeded ([\d.]+) seconds\.$/.exec(message);
  if (timeout) return `Le rendu TeX a dépassé ${Number(timeout[1]).toLocaleString("fr-FR")} secondes.`;
  const limit = /^(smiles|abc|tikz) source exceeds the (\d+) KiB limit\.$/.exec(message);
  if (limit) return `La source ${limit[1]} dépasse la limite de ${limit[2]} Kio.`;
  const empty = /^Empty (smiles|abc|tikz) source\.$/.exec(message);
  return empty ? `La source ${empty[1]} est vide.` : message;
}

/** Listen only to the host's explicit locale event. No DOM scanning or editor
 * replacement: callers update their own application-authored labels. */
export function onRichLocaleChange(update: () => void, signal?: AbortSignal): () => void {
  if (typeof window === "undefined" || signal?.aborted) return () => {};
  const target = window;
  const stop = () => { target.removeEventListener("lh:locale-changed", update); signal?.removeEventListener("abort", stop); };
  target.addEventListener("lh:locale-changed", update);
  signal?.addEventListener("abort", stop, { once: true });
  return stop;
}

export function richError(error: unknown): unknown {
  if (!(error instanceof Error) || error.name === "AbortError") return error;
  const message = richText(error.message);
  return message === error.message ? error : new Error(message, { cause: error });
}
