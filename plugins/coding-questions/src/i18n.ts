/** UI strings belong to this portable package. Saved questions, code, model
 * solutions and program output are deliberately never passed through here. */
const french: Record<string, string> = {
  "Code answer": "Votre code",
  "Submitted code": "Code envoyé",
  "Plain text": "Texte brut",
  "Loading highlighting…": "Chargement de la coloration…",
  "Tests passed": "Tests réussis",
  "Tests failed": "Tests échoués",
  "Could not run tests": "Impossible d’exécuter les tests",
  "Test output": "Résultats des tests",
  "Hide test output": "Masquer les résultats des tests",
  "Model solution": "Solution de référence",
  "Hide model solution": "Masquer la solution de référence",
  "Saved test result is unavailable.": "Le résultat enregistré des tests est indisponible.",
  "Test process exceeded the 30 second timeout": "L’exécution des tests a dépassé la limite de 30 secondes",
  "Test process exited without an exit code": "Le processus de test s’est arrêté sans code de sortie",
  "Stdout truncated at 64 KiB.": "La sortie standard a été limitée à 64 Kio.",
  "Stderr truncated at 64 KiB.": "La sortie d’erreur a été limitée à 64 Kio.",
  "Coding answers must be strings.": "La réponse de code doit être du texte.",
  "Coding submissions must be strings.": "Le code envoyé doit être du texte.",
  "Coding question payload is unavailable.": "Les données de la question de code sont indisponibles.",
  "Coding question test recipe is unavailable.": "La procédure de test de la question est indisponible.",
  "Coding question test recipe is invalid.": "La procédure de test de la question est invalide.",
};

export function codingText(message: string, document: Pick<Document, "documentElement">): string {
  if (document.documentElement?.lang?.toLowerCase().split("-")[0] !== "fr") return message;
  if (Object.hasOwn(french, message)) return french[message]!;
  const launch = /^Could not launch test process: (.*)$/s.exec(message);
  if (launch) return `Impossible de lancer les tests : ${launch[1]}`;
  const signal = /^Test process terminated by signal (.*)$/s.exec(message);
  return signal ? `Le processus de test a été arrêté par le signal ${signal[1]}` : message;
}

/** Refresh only controls owned by this mount, without remounting its editor or
 * replaying historical test processing. Callers dispose with the mount. */
export function watchCodingLocale(document: Pick<Document, "defaultView">, refresh: () => void): () => void {
  const target = document.defaultView;
  target?.addEventListener("lh:locale-changed", refresh);
  return () => target?.removeEventListener("lh:locale-changed", refresh);
}
