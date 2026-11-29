# Fiches pratiques : contrats et stockage V1

Cette capacité est propre au profil LearnHarness courant. Elle ne crée ni
chapitre fictif dans le plan natif, ni note de maîtrise dans le graphe. Les
contrats TypeScript partagés sont dans `src/core/study.ts` ; les données restent
sous `LH_DATA_DIR/study/state.json`.

## Sources et checkpoints

`captureStudySource({chatId,nodeId,evidenceIds?}, {getChat?,now?})` lit le plan et
les messages natifs. `buildStudySourceSnapshot(record,nodeId,options?)` est sa
forme pure, utilisée avec le préfixe déjà sauvegardé d’un checkpoint.
`listStudySourceNodes(chatId,options?)` retourne uniquement les nœuds existants,
avec un indicateur de présence de preuves, sans écrire de checkpoint.

Une preuve référence le véritable `messageId` natif, son index de contenu et,
pour une question, l’occurrence et la réponse enregistrée. Les identifiants des
groupes de projection de l’interface ne sont jamais utilisés comme ancres.
La prose est retenue quand son batch porte une question validée ou un
acquittement de checkpoint qui l’associe sans ambiguïté à un seul nœud.
Un batch non attribuable n’est pas affecté arbitrairement au dernier nœud vu.

Les questions non répondues, les acquittements temporaires, annulations, erreurs
et générations avortées ne prouvent aucune réponse. Les champs de solution
engagée du modèle et le payload privé des questions de plugins ne sont pas
copiés. Après une réponse native de quiz, le résultat observé peut être
`correct` ou `incorrect`. Une réponse libre et un résultat de plugin restent
`ungraded` : un JSON de notation propre à un plugin ne définit pas une mesure
universelle de réussite.

Le digest SHA256 couvre le nœud, ses arêtes adjacentes et les preuves retenues,
avec sérialisation canonique. Il exclut `capturedAt`, `chat.updatedAt` et
`plan.version`, qui ne sont pas des identités de contenu fiables.
`inspectStudySource(snapshot, options?)` vérifie les seules preuves scellées par
ce snapshot ; l’ajout d’un tour ultérieur n’invalide donc pas artificiellement
une ancienne preuve. Une modification du contenu ou du nœud produit `stale` ;
la disparition d’une preuve, d’un nœud ou de la session produit `missing`.

Le checkpoint commence comme `proposed`. La confirmation est une action
séparée ; le coordinateur d’intents ne confirme jamais lui-même. La politique
de confirmation n’est pas déduite de la présence d’un nœud dans l’historique.
Le coordinateur automatique exige un intent natif explicite, son acquittement
serveur réussi dans le même batch et au moins une question réellement répondue.
Il vérifie le fingerprint du nœud/arêtes scellé à l’exécution, puis capture
uniquement le préfixe sauvegardé jusqu’à l’acquittement. Un résultat incorrect
ou non évalué témoigne d’une activité ; il ne prouve aucune maîtrise.
Les reprises d’intents au redémarrage n’accordent pas une autorisation implicite
de génération automatique. Un snapshot identique est dédupliqué ; une nouvelle
source crée un nouveau checkpoint.

Limites : 96 preuves, 64 K caractères par preuve et 256 Kio par snapshot. Une
sélection trop grande est refusée explicitement, sans troncature cachée. Les
sessions de pratique sans nœud de plan natif ne sont pas transformées en
chapitres artificiels par ce constructeur.

## Fiches et versions

Une fiche possède une identité stable pour `(chatId,nodeId)`. Ses versions
conservent leur checkpoint, le digest accepté, le contenu et les propositions
de cartes. Le contenu comprend titre, objectif, idée essentielle, méthode,
exemple résolu, pièges, question de rappel et exercice de transfert.
`STUDY_CONTENT_LIMITS` fournit les mêmes limites au serveur et à l’éditeur.
Les textes sont conservés littéralement ; aucune bascule de langue ne réécrit
un titre, une formule ou un extrait de code.

Une édition attend la révision lue par l’utilisateur. Une sauvegarde en conflit
n’écrase pas la version concurrente. L’archivage est réversible et garde toutes
les versions ; aucune opération de suppression définitive n’est exposée.
Les brouillons de cartes ne modifient pas à eux seuls Flashcards ou FSRS.
L’import et ses reçus appartiennent à l’adaptateur spécialisé.

## Génération et concurrence

Le store enregistre l’acceptation avant le démarrage du worker, avec un
`attemptId`, le checkpoint confirmé, le digest et les révisions attendues.
Rejouer le même `attemptId` retourne son reçu. Une tâche active du même
checkpoint/digest/générateur est partagée ; un résultat déjà appliqué est
rejoué sans appel IA. Une véritable régénération exige une nouvelle tentative
manuelle avec `regenerate: true`. Remplacer une édition manuelle existante
exige en plus `replaceEdited: true`, issu d’une action explicite.

Les états sont `blocked`, `queued`, `running`, `ready`, `failed`, `cancelled`
et `interrupted`. Une tentative interrompue ou annulée n’est jamais relancée
par une simple lecture ou un redémarrage. Une reprise explicite utilise un
nouvel `attemptId`.

`commitGeneratedSheet` reçoit le résultat structuré et le digest des mêmes
preuves natives relues juste avant application. `null` signale honnêtement
que ces sources ne sont plus disponibles. Le résultat tardif est conservé
en `ready` mais n’est pas appliqué si la source, la révision de la fiche,
l’archivage ou une édition manuelle sont en conflit. Les cartes ne peuvent
référencer que des `evidenceIds` du snapshot accepté. Le store ne fait aucun
appel à un modèle et n’utilise jamais les clés IA.

## Fichiers et bornes

Le dossier est en mode `0700`, le ledger en `0600`. Les lectures refusent les
liens symboliques, liens physiques supplémentaires, permissions publiques,
fichiers non réguliers, données corrompues et versions futures. Une écriture
atomique utilise le helper natif et ne remplace jamais un ledger illisible.
Comme les chats upstream, un profil exige un unique processus propriétaire.
Chaque transaction synchrone lit, vérifie sa révision puis écrit sans `await` ;
les opérations asynchrones de génération restent à l’extérieur de cette
transaction. L’atomicité du helper protège le remplacement de fichier ; elle
ne constitue pas une garantie transactionnelle de base de données face à une
panne de disque ou une perte d’alimentation.

Bornes V1 : ledger de 16 Mio, 2 000 checkpoints, 1 000 fiches, 64 versions par
fiche, 4 000 tentatives ; aucun nettoyage silencieux d’historique. La pagination
est explicite avec un maximum de 50 éléments par page. Atteindre une limite
refuse l’écriture et conserve les données antérieures.

## Vérification isolée

Les tests `study-store.test.ts` et `study-sources.test.ts` utilisent des dossiers
temporaires et des messages synthétiques. Ils couvrent provenance, absence de
solutions anticipées, révisions optimistes, résultat tardif, interruptions,
isolation des profils, erreurs de stockage et permissions. Ils n’appellent
aucun fournisseur, ne valident aucune compréhension réelle et ne modifient
aucune donnée du propriétaire.
