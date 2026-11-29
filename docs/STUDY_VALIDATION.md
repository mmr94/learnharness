# Validation du parcours fiches et révision

État du 29 novembre 2026. Ces contrôles utilisent exclusivement des profils
temporaires, des contenus explicitement nommés « Validation locale » et un modèle
simulé en mémoire. Ils ne configurent aucun fournisseur, ne lisent aucun secret
personnel et ne valident pas la qualité pédagogique d’une réponse IA réelle.

## Parcours intégré vérifié

`tests/study-flow.test.ts` relie les services de production, avec le véritable
backend CJS de Flashcards et les fonctions natives de messages/outils :

1. Une conversation native possède un plan, une question répondue et une
   occurrence `study_checkpoint` accompagnée de son ACK serveur réel.
2. Le coordinateur retrouve cette occurrence persistée ; le snapshot reconstruit
   les preuves et les identifiants de messages depuis cette conversation.
3. La confirmation du checkpoint est explicite dans la fixture. Le worker natif
   reçoit une inférence simulée et publie une fiche structurée avec provenance.
4. L’import crée les cartes avec les opérations natives de Flashcards et leurs
   reçus durables. Les propositions gardent leurs vrais IDs `manual:…`.
5. Une séance courte révèle puis note les cartes ; le redémarrage exige un
   nouveau ticket sans réécrire les horaires ou les notes déjà enregistrées.

Les **5 tests d’intégration passent**. Ils vérifient aussi :

- isolation de deux profils, sans accès aux sources, fiches ou cartes du voisin ;
- lecture des échéances sans création de ticket ni modification de FSRS ;
- résultat conservé mais non appliqué lorsque la source native change ;
- édition manuelle préservée face à une génération tardive ;
- réimport d’une fiche modifiée sans réinitialiser les cartes ni leurs échéances ;
- profil de navigateur compatible avec les chemins réels du standalone.

Commande :

```sh
NODE_ENV=test node --import tsx --test tests/study-flow.test.ts
```

Le test ne démontre pas qu’une personne maîtrise une notion. Les verdicts de la
conversation sont des données de fixture, et les notes Flashcards restent une
autoévaluation du rappel. Aucune compétence n’est déduite du temps écoulé.

## Contrôle du paquet compilé

`scripts/smoke-study-flow.mjs` a été exécuté avec succès sur le paquet final
reconstruit après `npm run build` et `node scripts/build-server.mjs`. Il refuse
un ancien standalone ne contenant pas les routes Study. Il :

- copie le paquet hors du checkout et crée deux profils séparés ;
- prépare le premier avec la fixture intégrée, puis active Flashcards par son
  API native ; le second commence sans cours ni fiche ;
- charge `/study`, `/review`, la fiche et sa conversation via le véritable serveur
  Next, afin de détecter notamment les erreurs de frontière serveur/client ;
- vérifie les API, l’isolation, un rappel complet et le rejeu d’une note ;
- exerce la génération VAPID du paquet avec une autorité de test locale, sans
  enregistrer d’appareil ni envoyer de notification ;
- interdit les connexions et résolutions DNS externes dans les deux serveurs et
  exige qu’aucune tentative n’ait eu lieu ;
- arrête ses seuls processus et efface ses seuls répertoires temporaires.

Commandes :

```sh
node scripts/smoke-study-flow.mjs
node scripts/smoke-study-flow.mjs --hold
```

`--hold` conserve le premier serveur et affiche ses URL ainsi qu’un manifeste
privé, pour inspection navigateur. SIGINT ou SIGTERM arrête la fixture et nettoie
ses fichiers. Il ne faut pas utiliser de profil personnel pour cette inspection.

Le smoke normal et sa seconde exécution en mode `--hold` passent tous deux.
Les pages HTML `/study`, `/review`, `/study/:id` et `/chat/:id` répondent avec
HTTP 200. Les deux cartes natives sont disponibles ; le parcours HTTP
`next → reveal → rate → rejeu de rate → finish` enregistre une seule note. Le
second profil ne peut lire ni la fiche ni sa conversation et ne contient aucune
fiche. La clé VAPID publique décodée fait 65 octets ; aucune clé privée n’est
exposée. Les deux serveurs enregistrent **zéro tentative de connexion externe**.

Ces passages ont lieu après correction des deux régressions révélées par le
paquet réel : cycle SSR des réglages et pagination interne des sources au-delà
de la limite du store. Le test dédié de pagination couvre 123 nœuds, avec
61 fiches actives et 62 archivées, pour préserver toutes les associations.

## Contrôle visuel du navigateur

Le contrôle manuel a été réalisé sur le serveur compilé conservé par `--hold`,
avec la seule fixture temporaire. Les largeurs de viewport de **390, 768 et
1280 pixels** ne présentent aucun débordement horizontal. Aucune erreur
JavaScript n’a été observée dans la console.

À 390 pixels, les interactions suivantes ont été vérifiées :

- modification de l’« Idée clé », enregistrement de la version 2 et retour du
  focus ; import explicite après édition avec deux cartes associées sur deux ;
- affichage des versions 1 et 2 dans l’historique, archivage confirmé puis
  restauration de la fiche ;
- recherche sans résultat avec état vide, puis retour de la fiche à l’effacement
  du filtre ; affichage des checkpoints ;
- séance de trois minutes limitée aux cartes de la fiche, avec la dernière
  carte neuve : réponse absente avant révélation, pause et reprise, note « Bien »,
  puis fin automatique lorsque la sélection est vide ;
- compteur d’une carte révisée, historique de deux séances et disponibilité
  actualisée à zéro nouveauté sans rechargement de page ;
- ouverture des paramètres depuis la bibliothèque sans erreur d’initialisation ;
  passage français → anglais → français en conservant le titre et le contenu
  de la leçon.

Les boutons de la fenêtre Rappels mesurent au moins 44 pixels. Deux captures
d’écran ont été affichées pendant le contrôle. Aucune permission système n’a
été sollicitée, aucun fournisseur IA n’a été connecté et aucun envoi Push réel
n’a été effectué. L’onglet de contrôle a été fermé et le viewport réinitialisé.

Ces vérifications de viewport ne démontrent pas l’installation ni le rendu sur
un téléphone physique. La réception d’un vrai Web Push et une inférence réelle
restent également des vérifications distinctes ; aucune n’est revendiquée ici.
