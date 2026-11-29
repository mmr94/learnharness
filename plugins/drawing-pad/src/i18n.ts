/** Plugin-owned messages; learner content and frozen question images stay unchanged. */
const french: Record<string, string> = {
  "Draw": "Dessiner", "Draw (unsent)": "Dessiner (non envoyé)", "Drawing pad": "Bloc de dessin",
  "Undo drawing": "Annuler le dernier trait", "Toggle pen/eraser": "Basculer stylo/gomme",
  "Pen": "Stylo", "Eraser": "Gomme", "Hand": "Main", "Undo": "Annuler", "Clear": "Effacer",
  "Drawing sheet": "Feuille de dessin", "Frozen question reference": "Énoncé figé de la question",
  "Draw with a finger, mouse or pen; pan with Hand or a right mouse drag": "Dessinez au doigt, à la souris ou au stylet ; déplacez la feuille avec Main ou le bouton droit",
  "Drawing tools. {tool} selected.": "Outils de dessin. Outil sélectionné : {tool}.",
  "Preparing drawing sheet…": "Préparation de la feuille de dessin…",
  "Dark mode ink color": "Couleur du tracé en mode sombre", "Light mode ink color": "Couleur du tracé en mode clair", "Image scale": "Échelle de l’image",
  "Six-digit hex color. Recolors all unsent ink when this app theme mode is active.": "Couleur hexadécimale à six chiffres. Recolore les traits non envoyés lorsque ce mode d’affichage est actif.",
  "Export percentage (default 50%). Applied before the fixed 2000 × 2000 pixel cap. Does not change the drawing surface.": "Pourcentage d’export (50 % par défaut), appliqué avant la limite de 2000 × 2000 pixels. Ne modifie pas la surface de dessin.",
  "Enter a percentage greater than 0 and at most 100.": "Saisissez un pourcentage supérieur à 0 et inférieur ou égal à 100.",
  "Use a six-digit hex color, for example #facc15.": "Utilisez une couleur hexadécimale à six chiffres, par exemple #facc15.",
  "Problem": "Exercice", "Probe": "Évaluation initiale", "Recall": "Rappel", "Prediction": "Prédiction", "Check": "Vérification", "Explain": "Explication", "Question": "Question",
  " · select all that apply": " · choisissez toutes les réponses pertinentes", "I don't know": "Je ne sais pas", "Other…": "Autre…",
  "Could not create the drawing canvas.": "Impossible de créer la surface de dessin.",
  "Could not read the drawing canvas.": "Impossible de lire la surface de dessin.",
  "The drawing sheet is not visible.": "La feuille de dessin n’est pas visible.",
  "Drawing is unavailable in this browser.": "Le dessin est indisponible dans ce navigateur.",
  "The question reference is not visible.": "L’énoncé de référence n’est pas visible.",
  "Could not capture the complete question reference.": "Impossible de capturer l’énoncé complet de référence.",
  "No visible ink could be captured. Your drawing has been kept.": "Aucun tracé visible n’a pu être capturé. Votre dessin est conservé.",
  "No visible ink could be captured at the export resolution. Your drawing has been kept.": "Aucun tracé visible à cette résolution d’export. Votre dessin est conservé.",
  "Could not export your drawing. Your drawing has been kept.": "Impossible d’exporter votre dessin. Votre dessin est conservé.",
  "Could not encode your drawing. Your drawing has been kept.": "Impossible d’encoder votre dessin. Votre dessin est conservé.",
  "Could not encode a reference font.": "Impossible d’encoder une police de référence.",
  "Could not read a reference font.": "Impossible de lire une police de référence.",
  "A reference font was empty.": "Une police de référence est vide.",
  "The captured drawing sheet was reset. Review the current input and submit again.": "La feuille capturée a été réinitialisée. Vérifiez votre réponse actuelle et envoyez-la à nouveau.",
};
export function t(message: string, values?: Record<string, string>): string {
  const lang = typeof document === "undefined" ? "en" : document.documentElement?.lang ?? "en";
  const result = /^fr(?:-|$)/i.test(lang) ? french[message] ?? message : message;
  return values ? result.replace(/\{(\w+)\}/g, (match, key: string) => values[key] ?? match) : result;
}
export function onLocaleChange(update: () => void): () => void {
  if (typeof window === "undefined" || typeof window.addEventListener !== "function") return () => {};
  window.addEventListener("lh:locale-changed", update);
  return () => window.removeEventListener("lh:locale-changed", update);
}
