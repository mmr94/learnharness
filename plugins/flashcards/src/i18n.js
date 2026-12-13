/** Plugin-owned UI messages. Learner/model text never goes through msg(). */
const french = {
  'Flashcards': 'Fiches de révision', 'Generate flashcards': 'Générer des fiches', 'Start': 'Démarrer', 'Cancel': 'Annuler',
  'Question (Markdown)': 'Question (Markdown)', 'Answer (Markdown)': 'Réponse (Markdown)', 'Add cue': 'Ajouter une question',
  'Create card': 'Créer une fiche', 'Name': 'Nom', 'Save': 'Enregistrer', 'Edit cue': 'Modifier la question',
  'Delete flashcards?': 'Supprimer les fiches ?', 'Delete empty decks too': 'Supprimer aussi les paquets vides',
  'Delete': 'Supprimer', 'Edit': 'Modifier', 'Close': 'Fermer', 'Deck memberships': 'Paquets associés',
  'Memberships share the same cues, schedule, and history. Keep at least one deck.': 'Les paquets partagent les mêmes questions, le calendrier et l’historique. Conservez au moins un paquet.',
  'Save memberships': 'Enregistrer les associations', 'Choose at least one deck.': 'Choisissez au moins un paquet.',
  'Deck settings': 'Réglages du paquet', 'Create deck': 'Créer un paquet', 'Deck name': 'Nom du paquet',
  'New propositions per day': 'Nouvelles notions par jour', 'Create': 'Créer', 'Enter a deck name.': 'Saisissez un nom de paquet.',
  'Delete deck…': 'Supprimer le paquet…', 'Choose a file for flashcards': 'Choisir un fichier pour les fiches',
  'Generate': 'Générer', 'Generate from file…': 'Générer à partir d’un fichier…',
  'Update LearnHarness to generate flashcards from files.': 'Mettez LearnHarness à jour pour générer des fiches à partir de fichiers.',
  'Decks': 'Paquets', 'Search decks, propositions, and cues': 'Rechercher des paquets, notions et questions',
  'Search flashcards': 'Rechercher des fiches', 'Review all': 'Tout réviser', 'Practice all': 'Tout entraîner',
  'Delete selected': 'Supprimer la sélection', 'Clear': 'Effacer', 'Review selected': 'Réviser la sélection',
  'Practice selected': 'Entraîner la sélection', 'Choose one file at a time.': 'Choisissez un seul fichier à la fois.',
  'Converting file…': 'Conversion du fichier…', 'Preparing generation…': 'Préparation de la génération…',
  'No flashcards were generated from this file.': 'Aucune fiche n’a été générée à partir de ce fichier.',
  'Cancel generation': 'Annuler la génération', 'Retry failed…': 'Réessayer les échecs…', 'Retry saving': 'Réessayer l’enregistrement',
  'Desired retention (%)': 'Rétention souhaitée (%)', 'Learning steps (minutes)': 'Étapes d’apprentissage (minutes)',
  'Relearning steps (minutes)': 'Étapes de réapprentissage (minutes)', 'Day starts at (hour)': 'Début de la journée (heure)',
  'Generation chunk budget (estimated tokens)': 'Budget par lot de génération (tokens estimés)', 'Model': 'Modèle',
  'Follow cheap slot': 'Suivre le modèle économique',
  'Wait for generation to finish or cancel it before deleting content.': 'Attendez la fin de la génération ou annulez-la avant de supprimer du contenu.',
  'Enter at least one learning step.': 'Saisissez au moins une étape d’apprentissage.',
  'Use whole minutes, separated by spaces or commas (for example 1m 10m).': 'Utilisez des minutes entières, séparées par des espaces ou des virgules (par exemple 1m 10m).',
  'Steps must be increasing positive whole minutes, each shorter than one day.': 'Les étapes doivent être des minutes entières positives, croissantes et inférieures à une journée.',
  'New': 'Nouveau', 'Learning': 'Apprentissage', 'Review': 'Révision', 'Relearning': 'Réapprentissage',
  'Spaced repetition': 'Répétition espacée', 'Loading statistics…': 'Chargement des statistiques…', 'Current states': 'États actuels',
  'Active propositions with at least one cue.': 'Notions actives comportant au moins une question.',
  'Scheduled due': 'Échéances prévues', 'Current scheduled due dates.': 'Dates de révision actuellement prévues.',
  'Scheduled reviews': 'Révisions effectuées', 'Scheduled review ratings recorded each day.': 'Évaluations de révision enregistrées chaque jour.',
  'Overdue': 'En retard', 'Today': 'Aujourd’hui', 'No data available.': 'Aucune donnée disponible.',
  'Flashcard practice': 'Entraînement avec les fiches', 'Flashcard review': 'Révision des fiches',
  'Practice mode does not change your review schedule.': 'Le mode entraînement ne modifie pas votre calendrier de révision.',
  'Practice complete.': 'Entraînement terminé.', 'Next': 'Suivant', 'Reveal answer': 'Afficher la réponse', 'Space': 'Espace',
  'Retry next card': 'Réessayer la fiche suivante', 'Loading next card…': 'Chargement de la fiche suivante…',
  'No cards due in this selection.': 'Aucune fiche à réviser dans cette sélection.',
  'Again': 'À revoir', 'Hard': 'Difficile', 'Good': 'Bien', 'Easy': 'Facile',
  'Decks…': 'Paquets…', 'Move up': 'Monter', 'Move down': 'Descendre', 'Rename deck': 'Renommer le paquet',
  'Deck actions': 'Actions du paquet', 'Proposition actions': 'Actions de la notion', 'Cue actions': 'Actions de la question',
  'Cue': 'Question', 'Archive': 'Archives', 'Flashcards library': 'Bibliothèque de fiches', 'Propositions': 'Notions',
  'Due': 'À réviser', 'New today': 'Nouvelles aujourd’hui', 'No matching flashcards.': 'Aucune fiche correspondante.',
  'No flashcards yet. Pick knowledge or upload a file above to generate your first cues.': 'Aucune fiche pour le moment. Choisissez des notions ou importez un fichier ci-dessus pour générer vos premières questions.',
  'Use + to create a deck or generate your first flashcards.': 'Touchez + pour créer un paquet ou générer vos premières fiches.',
  'Deck not found.': 'Paquet introuvable.', 'Target unavailable.': 'Notion indisponible.',
  'The library changed. Reload and confirm the deletion again.': 'La bibliothèque a changé. Rechargez-la et confirmez à nouveau la suppression.',
};
Object.assign(french, {
  "Unsupported or invalid Flashcards data. No data was changed.": "Données de fiches invalides ou incompatibles. Aucune donnée n’a été modifiée.",
  "Desired retention must be between 70% and 99%.": "La rétention souhaitée doit être comprise entre 70 % et 99 %.",
  "Use nonempty, increasing whole-minute steps shorter than one day.": "Utilisez des étapes non vides, croissantes, en minutes entières et inférieures à une journée.",
  "Study-day start must be a whole hour from 0 to 23.": "Le début de la journée doit être une heure entière entre 0 et 23.",
  "Input budget must be a positive safe whole number.": "Le budget d’entrée doit être un entier positif valide.",
  "Invalid model override.": "Modèle personnalisé invalide.",
  "Invalid thinking level.": "Niveau de raisonnement invalide.",
  "Select at least one proposition.": "Sélectionnez au moins une notion.",
  "This app build does not provide the plugin capabilities required by Flashcards.": "Cette version de l’application ne fournit pas les fonctions requises par les fiches de révision.",
  "Flashcards is disabled.": "Les fiches de révision sont désactivées.",
  "Could not read the knowledge graph.": "Impossible de lire le graphe de connaissances.",
  "Proposition not found.": "Notion introuvable.",
  "File source not found.": "Fichier source introuvable.",
  "Configure the cheap model slot or choose a Flashcards model override.": "Configurez le modèle économique ou choisissez un modèle personnalisé pour les fiches.",
  "The selected model is unavailable. Choose a configured model.": "Le modèle sélectionné est indisponible. Choisissez un modèle configuré.",
  "The selected thinking level is not supported by this model.": "Ce modèle ne prend pas en charge le niveau de raisonnement sélectionné.",
  "This request ID was already used for different work.": "Cet identifiant de requête a déjà été utilisé pour une autre action.",
  "The target is no longer in the graph.": "La notion ne figure plus dans le graphe.",
  "Daily limit must be a nonnegative safe whole number.": "La limite quotidienne doit être un entier positif ou nul valide.",
  "Invalid deletion options.": "Options de suppression invalides.",
  "Select content to delete.": "Sélectionnez le contenu à supprimer.",
  "Selected card no longer exists.": "La fiche sélectionnée n’existe plus.",
  "Replacement decks are no longer used. Reload Flashcards.": "Les paquets de remplacement ne sont plus utilisés. Rechargez les fiches.",
  "Keep at least one deck membership.": "Conservez au moins un paquet associé.",
  "This card changed elsewhere. Reload before saving.": "Cette fiche a été modifiée ailleurs. Rechargez-la avant d’enregistrer.",
  "This card changed elsewhere. Reload before deleting.": "Cette fiche a été modifiée ailleurs. Rechargez-la avant de supprimer.",
  "Card not found.": "Fiche introuvable.",
  "Item not found.": "Élément introuvable.",
  "Select proposition IDs.": "Sélectionnez des identifiants de notions.",
  "A generation batch is already active.": "Un lot de génération est déjà en cours.",
  "File generation batch not found.": "Lot de génération de fichier introuvable.",
  "No failed file chunks remain to retry.": "Il ne reste aucun lot de fichier en échec à réessayer.",
  "The saved file source changed. Retry was not started.": "Le fichier source enregistré a changé. La nouvelle tentative n’a pas démarré.",
  "The generation plan expired. Run preflight again.": "Le plan de génération a expiré. Relancez la préparation.",
  "The library or model changed. Run preflight again.": "La bibliothèque ou le modèle a changé. Relancez la préparation.",
  "The file changed. Run preflight again.": "Le fichier a changé. Relancez la préparation.",
  "Selected knowledge changed. Run preflight again.": "Les connaissances sélectionnées ont changé. Relancez la préparation.",
  "Batch not found.": "Lot introuvable.",
  "Selected deck no longer exists.": "Le paquet sélectionné n’existe plus.",
  "Invalid review selection.": "Sélection de révision invalide.",
  "Invalid cue selection: use an array of cue IDs.": "Sélection de questions invalide : utilisez une liste d’identifiants de questions.",
  "This review expired. Load the next card.": "Cette révision a expiré. Chargez la fiche suivante.",
  "This review changed elsewhere. Load the next card.": "Cette révision a été modifiée ailleurs. Chargez la fiche suivante.",
  "The proposition is no longer in the graph.": "La notion ne figure plus dans le graphe.",
  "The review selection changed. Load the next card.": "La sélection de révision a changé. Chargez la fiche suivante.",
  "This card is no longer available in the review selection.": "Cette fiche n’est plus disponible dans la sélection de révision.",
  "Reveal the answer before rating.": "Affichez la réponse avant de l’évaluer.",
  "The new-proposition limit has been reached for this deck.": "La limite de nouvelles notions a été atteinte pour ce paquet.",
  "This proposition is not due.": "Cette notion n’est pas encore à réviser.",
  "Invalid rating.": "Évaluation invalide.",
  "File name must not contain control characters.": "Le nom du fichier ne doit pas contenir de caractères de contrôle.",
  "Source Markdown must not be empty.": "Le Markdown source ne doit pas être vide.",
  "Source Markdown must contain valid Unicode, without unpaired surrogates.": "Le Markdown source doit contenir du texte Unicode valide.",
  "Source Markdown exceeds the 2 MiB UTF-8 limit.": "Le Markdown source dépasse la limite de 2 Mio en UTF-8."
});
const patterns = [
  [/^(\d+) selected$/, count => `${count} sélectionné${Number(count) > 1 ? 's' : ''}`],
  [/^(\d+) cues$/, count => `${count} question${Number(count) > 1 ? 's' : ''}`],
  [/^(\d+) (?:card|cards) remaining$/, count => `${count} fiche${Number(count) > 1 ? 's restantes' : ' restante'}`],
  [/^(\d+) ready$/, count => `${count} prête${Number(count) > 1 ? 's' : ''}`],
  [/^No cards ready\. Next due (.*)\.$/, date => `Aucune fiche disponible. Prochaine révision : ${date}.`],
  [/^(Again|Hard|Good|Easy) · (.*)$/, (label, interval) => `${french[label]} · ${interval.replace(/d$/, 'j')}`],
  [/^(.*) \(approximately (.*) input tokens\)$/, (source, tokens) => `${source} (environ ${tokens} tokens en entrée)`],
  [/^Generation: (.*) · (.*)\/(.*) chunks · (.*) cues added$/, (status, done, total, added) => `Génération : ${{ running: 'en cours', pending: 'en attente', queued: 'en attente', cancelling: 'annulation', cancelled: 'annulée', completed: 'terminée', failed: 'échec', interrupted: 'interrompue' }[status] || status} · ${done}/${total} lots · ${added} question(s) ajoutée(s)`],
  [/^Chunk (.*): (.*)$/, (id, error) => `Lot ${id} : ${translate(error)}`],
  [/^(.*) propositions$/, count => `${count} notions`],
  [/^(.*) must not be blank\.$/, field => `${({name: 'Le nom', question: 'La question', answer: 'La réponse'})[field] || field} ne doit pas être vide.`],
  [/^Could not read Flashcards data: (.*)$/, error => `Impossible de lire les données des fiches : ${error}`],
  [/^Selected proposition is no longer in the graph: (.*)$/, id => `La notion sélectionnée ne figure plus dans le graphe : ${id}`],
  [/^No birth source is recorded for (.*)\.$/, name => `Aucune source d’origine n’est enregistrée pour ${name}.`],
  [/^Select (.*)$/, name => `Sélectionner ${name}`],
  [/^Toggle (.*)$/, name => `Déplier ou replier ${name}`],
  [/^(\d+) (?:cue|cues) will be deleted from every deck\. Targets with no remaining cues and their schedules will be removed\. Past review statistics are kept\. Learning-graph data is unchanged\.$/, count => `${count} question(s) seront supprimées de tous les paquets. Les notions sans question et leur calendrier seront supprimés. Les statistiques de révision sont conservées. Le graphe d’apprentissage reste inchangé.`],
];
export function locale() { return typeof document !== 'undefined' && document.documentElement?.lang?.toLowerCase().startsWith('fr') ? 'fr-FR' : 'en'; }
export function translate(source) {
  if (typeof source !== 'string' || locale() !== 'fr-FR') return source;
  if (Object.hasOwn(french, source)) return french[source];
  for (const [pattern, replacement] of patterns) { const match = pattern.exec(source); if (match) return replacement(...match.slice(1)); }
  return source;
}
const marker = Symbol('flashcards-ui-message');
export function msg(source) { return source?.[marker] ? source : { [marker]: true, source }; }
export function resolve(value) { return value?.[marker] ? translate(typeof value.source === 'function' ? value.source() : value.source) : value; }
let activationSignal;
/** One plugin activation owns all explicitly bound static labels. View-owned
 * controls may additionally pass their narrower signal to onLocaleChange. */
export function setLocaleLifetime(signal) {
  activationSignal = signal;
  signal?.addEventListener('abort', () => { if (activationSignal === signal) activationSignal = undefined; }, { once: true });
}
const relays = new WeakMap();
export function onLocaleChange(callback, signal = activationSignal) {
  const target = typeof document === 'undefined' ? undefined : document.defaultView;
  if (!target?.addEventListener || signal?.aborted) return () => {};
  let relay = relays.get(target);
  if (!relay) {
    const callbacks = new Set();
    const listener = () => { for (const notify of [...callbacks]) notify(); };
    relay = { callbacks, listener }; relays.set(target, relay);
    target.addEventListener('lh:locale-changed', listener);
  }
  relay.callbacks.add(callback);
  let disposed = false;
  const cleanup = () => {
    if (disposed) return; disposed = true;
    relay.callbacks.delete(callback); signal?.removeEventListener('abort', cleanup);
    if (!relay.callbacks.size) { target.removeEventListener('lh:locale-changed', relay.listener); relays.delete(target); }
  };
  signal?.addEventListener('abort', cleanup, { once: true });
  return cleanup;
}
/** Only explicitly marked authored labels are reactive. The WeakRef prevents
 * detached transient labels from retaining an entire question or learner draft. */
const bindings = new WeakMap();
export function bindText(node, value, attribute) {
  const key = attribute || 'textContent';
  let slots = bindings.get(node); if (!slots) { slots = new Map(); bindings.set(node, slots); }
  const previous = slots.get(key);
  const binding = previous || { value, rendered: undefined };
  binding.value = value;
  const apply = target => {
    const text = String(resolve(binding.value) ?? ''); binding.rendered = text;
    if (attribute) target.setAttribute(attribute, text); else target.textContent = text;
  };
  slots.set(key, binding); apply(node);
  if (!value?.[marker] || previous) return node;
  const ref = new WeakRef(node);
  const cleanup = onLocaleChange(() => {
    const target = ref.deref(); if (!target) { cleanup(); return; }
    const actual = attribute ? target.getAttribute(attribute) : target.textContent;
    // A direct application write supersedes our previous label, for example
    // clearing a resolved error. Never restore obsolete text on locale change.
    if (actual !== binding.rendered) return;
    apply(target);
  });
  return node;
}
export function bindAttribute(node, attribute, source) { return bindText(node, msg(source), attribute); }
