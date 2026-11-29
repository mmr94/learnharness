# Limiter les intermédiaires Docker de LearnHarness

`cleanup-build-images.mjs` prépare ou exécute un nettoyage limité à des **IDs complets explicitement choisis**, retrouvés dans les logs classiques de builds LearnHarness désignés par l’administrateur. Il ne lance aucun build. La simulation est le comportement par défaut et n’écrit aucun tag.

Le runtime utilise déjà le payload Next standalone : environ 180 Mio sur le Mac contrôlé, hors base Linux/Chromium. Les SDK, dépendances des plugins et caches de développement appartiennent à la compilation ; ce helper ne les modifie pas. Il ne réduit pas les modules Canvas/Resvg, Chromium, les plugins intégrés ou le kit d’écriture de plugins.

Les 17 intermédiaires de nos anciens builds supprimés lors de l’intervention du 29 novembre 2026 ont rendu **19 287 060 480 octets sur le système de fichiers**. Leur estimation par différences de tailles logiques était seulement de 2 937 621 106 octets. Des couches sont partagées : une somme de tailles Docker ne prédit pas l’espace effectivement rendu. Le helper retourne donc `reclaimedBytes: null`. Pour une mesure, relever l’espace disponible avant/après dans une fenêtre stable, sans écriture de sauvegarde ou autre tâche qui fausserait cette différence.

## Avant une utilisation

Conserver les logs complets d’un build provenant de la source LearnHarness validée, son code de sortie et les preuves de source de la procédure de [livraison](../docs/PHASE2_RELEASE.md) et d’[export](../docs/SOURCE_EXPORT.md). Les logs sont une preuve locale fournie par l’opérateur ; le helper n’authentifie pas leur auteur et n’établit pas à lui seul le lien entre source, image et livraison. Ne pas lui fournir des logs issus d’une commande tierce ou réassemblés à la main.

Sélectionner les IDs complets des seuls intermédiaires abandonnés et fournir séparément tous les IDs actifs, stables et nécessaires au retour arrière. Toute autre image à conserver sans tag ni conteneur doit également être déclarée avec `--protect`. Les noms de release ne sont pas résolus implicitement. Les IDs sont obligatoirement `sha256:` suivi de 64 caractères hexadécimaux ; les préfixes de 12 caractères présents dans les logs servent de preuve textuelle et doivent correspondre sans ambiguïté dans l’inventaire complet. Ils ne sont jamais transmis à Docker comme cible.

Exemple de **simulation**, avec des valeurs à remplacer :

```sh
node scripts/cleanup-build-images.mjs \
  --log /chemin/prive/build-app.log \
  --candidate 'sha256:<64 caracteres hexadecimaux du premier intermediaire>' \
  --candidate 'sha256:<64 caracteres hexadecimaux du second intermediaire>' \
  --protect 'sha256:<64 caracteres hexadecimaux du runtime actif>' \
  --protect 'sha256:<64 caracteres hexadecimaux de la passerelle active>' \
  --protect 'sha256:<64 caracteres hexadecimaux de chaque image de retour arriere>'
```

Les paramètres et le rapport ne demandent ni credentials, ni configuration d’un compte, ni chemin de profil. Le rapport contient les IDs, digests des logs et numéros de lignes ; il n’affiche ni leur contenu, ni l’environnement des images/conteneurs, ni les erreurs brutes de Docker. Les logs eux-mêmes doivent rester privés.

## Application et borne de concurrence

Après lecture du plan, l’exécution exige **les deux options** `--apply --exclusive-maintenance`. Cette seconde option atteste que l’administrateur a organisé une fenêtre sans autre gestion des images candidates : autres builds, tags, pulls, suppressions et créations de consommateurs doivent être coordonnés. Ce n’est pas un verrou Docker universel, et le helper ne l’impose pas aux autres programmes. Aucune tâche périodique de nettoyage n’est installée par ce fichier.

Les commandes de build/maintenance LearnHarness doivent être sérialisées avec le verrou opérationnel existant et conserver leurs preuves avant de proposer un nettoyage. Le wrapper du workflow doit établir les IDs complets à partir du log de **sa propre invocation**, avec source exportée, SHA, daemon, statut et `iidfile` ; une simple différence globale d’inventaire ne suffit pas. Une fois ce contrat vérifié, `--exclusive-maintenance` peut autoriser le wrapper à transmettre automatiquement sa liste explicite, sans revue manuelle de chaque image.

Pour réutiliser les gardes, le module exporte `readEvidence(logPaths)`, `readSnapshot(run?)`, `proposeCleanupCandidates(snapshot, { candidates, protectedIds }, evidence)` et `cleanupBuildImages(options, dependencies?)`. La proposition pure retourne `{ planned, retained }`, avec preuves et raisons ; elle vérifie **toutes** les provenances avant de conserver les images référencées ou dépendantes et leurs ancêtres. Les autres erreurs de provenance, d’ambiguïté ou de métadonnées restent bloquantes. Elle ne collecte aucun candidat depuis les logs ou l’inventaire. Si `planned` est vide, le wrapper enregistre le résultat sans appeler l’exécution stricte. Sinon il passe les IDs `planned[].id` au helper, qui revalide toutes ses conditions avant d’agir. Le raccord aux fichiers de déploiement est maintenu séparément de ces exports.

Les contrôles du helper sont les suivants :

- Inventaire complet des images et de **tous** les conteneurs, arrêtés compris ; refus d’un inventaire incomplet ou modifié pendant la collecte.
- Refus des images avec tags ou digests, des images consommées et de tous leurs ancêtres ; conservation des références explicitement protégées et de leurs métadonnées.
- Refus de tout enfant extérieur à la sélection. Les préfixes de `RootFS.Layers` protègent également un descendant dont `Parent` est absent, ainsi qu’une relation ambiguë à couches identiques. Cela peut conserver du cache supplémentaire. Un candidat sans `Parent` exploitable est refusé.
- Refus global lorsqu’un conteneur possède un montage `type=image` : le nom d’origine exposé par l’inspection ne suffit pas à certifier l’ID épinglé après un retag. Ce cas nécessite une analyse manuelle.
- Nouveau contrôle des logs, du graphe et des références avant chaque suppression ; ordre des feuilles vers les parents. Aucun conteneur, cache BuildKit, volume, fichier de profil ou sauvegarde n’est supprimé.

L’exécution crée temporairement **une référence dans un dépôt UUID propre**, `learnharness-build-cleanup/<uuid>:temporary`, puis demande uniquement `docker image rm --no-prune <cette-reference>`. Le helper n’utilise jamais `rm` par ID, `--force` ou `prune`. Le dépôt temporaire est réservé à cette invocation ; aucun autre outil ne doit le retaguer ou y publier un digest.

Cette référence évite la course où une suppression par ID retirerait un unique tag apparu après l’inspection. Un tag/digest étranger ou un consommateur apparu avant le traitement de la suppression par Docker conserve l’image via ses gardes natives ; le helper vérifie le résultat et s’arrête si elle subsiste. Les API Docker ne fournissent pas de transaction globale visible avec toutes les opérations concurrentes du daemon : **aucune atomicité absolue n’est revendiquée**. Les relectures et les tests simulés ne remplacent pas la fenêtre de maintenance exigée.

## Interruption

Avant de créer le tag, le CLI écrit **synchroniquement** sur stderr un reçu JSON `temporary-reference-pending` avec son nom et l’ID attendu ; une erreur d’écriture bloque la création du tag. Capturer les sorties dans le journal privé de l’intervention. Un wrapper important la fonction doit fournir un `onProgress` qui conserve ce reçu synchroniquement avant de rendre la main. Le tag peut ne pas avoir été créé, ou subsister après une interruption/erreur Docker. Le rapport final indique les images dont la disparition a été contrôlée et la référence temporaire éventuellement en attente ; une absence de réponse ne vaut pas confirmation de suppression.

Le helper ne balaie ni ne récupère les tags d’une précédente invocation. Pour une référence laissée en attente, vérifier manuellement son **nom exact**, l’ID attendu du reçu, les tags/digests et tous les consommateurs/enfants, pendant la même fenêtre de maintenance. Retirer uniquement cette référence propre après cette vérification. Ne pas relancer une suppression par ID ou une suppression par motif ; ne pas ajouter un tag en attente à la sélection en supposant qu’il est inutilisé.

## Validation hors serveur

```sh
NODE_ENV=test node --import tsx --test tests/build-image-cleanup.test.ts
node --check scripts/cleanup-build-images.mjs
node scripts/cleanup-build-images.mjs --help
```

La suite utilise un faux Docker en mémoire et des logs synthétiques ; elle ne contacte aucun daemon et n’exerce aucun nettoyage réel. Elle couvre notamment les références actives/stables/étrangères, les descendants sans `Parent`, les conteneurs arrêtés, les courses entre dernier contrôle et suppression, les collisions du dépôt temporaire et les interruptions partielles. Un essai opérationnel ne doit pas être confondu avec ces régressions.

Sources primaires consultées : [suppression d’images et `--no-prune`](https://docs.docker.com/reference/cli/docker/image/rm/), [évolution de `Parent` dans l’API](https://docs.docker.com/reference/api/engine/version-history/), [traitement Moby d’une référence nommée et d’un ID](https://github.com/moby/moby/blob/master/daemon/images/image_delete.go), [montages d’images](https://docs.docker.com/engine/storage/image-mounts/). La note explique les garde-fous de ce helper ; elle ne remplace pas la validation de la version Docker du serveur avant son premier usage.
