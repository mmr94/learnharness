# Construire et conserver les preuves Docker

Le chemin de référence utilise l’archive produite par `deploy/export-source.py`
et son rapport JSON. Les adaptateurs ne lisent aucun checkout comme contexte :
Docker reçoit le tar vérifié sur stdin. La passerelle reçoit une projection tar
limitée à son code, sa licence, son manifeste, ses trois icônes et son worker
public s’il existe dans cette version. Aucun fichier n’est extrait sur l’hôte.

Les anciens appels de `publish.sh` restent compatibles avec leur transfert rsync
et leur activation historiques. Ils ne sont pas autoritatifs pour une livraison
immuable et n’appellent jamais le helper de nettoyage. Les anciens appels de
`build-gateway.sh` conservent aussi leur fonctionnement. Tous les chemins ajoutent
`docker build --force-rm` : cette option concerne les conteneurs intermédiaires de
cette construction, y compris en cas d’échec ; ce n’est pas une suppression forcée
ou globale d’images.

## Construction depuis un export

Sur le serveur, depuis des scripts d’une version d’outillage approuvée :

```sh
NODE_BIN=/var/www/learnharness/toolchain/node sh releases/OUTILLAGE/deploy/publish.sh VERSION --from-export --source-archive /chemin/absolu/source.tar --source-report /chemin/absolu/source.json
NODE_BIN=/var/www/learnharness/toolchain/node sh releases/OUTILLAGE/deploy/build-gateway.sh VERSION --from-export --source-archive /chemin/absolu/source.tar --source-report /chemin/absolu/source.json
```

Ce nouveau mode est **build-only** : aucun transfert, changement de conteneur,
activation ou rollback de données n’est effectué. App et passerelle sont deux
constructions distinctes, chacune sous le verrou opérationnel
`.release-update.lock`, sans double acquisition imbriquée. Le serveur utilise
explicitement son Node installé sous `toolchain/` ; `NODE_BIN` permet un autre
chemin absolu approuvé, sans dépendre d’un Node global.

Le rapport doit correspondre à un export effectivement publié, avec commit
complet et SHA256 identique au tar. `appCommit` désigne ce commit source.
`toolCommit` n’est renseigné que si les octets réels du wrapper et du helper
correspondent aux membres de cette même archive. Sinon il vaut `null`, avec les
hashes réels de l’outillage conservés séparément. Aucun SHA n’est déduit d’un nom
de dossier ou inventé à partir d’une version applicative.

Une ancienne archive valide sans helper reste constructible sans nettoyage.
Un helper absent ou incompatible permet également cette reconstruction simple.
Cette reconstruction ne consulte que les listes d’IDs ; les gardes de graphe
du nettoyage ne peuvent pas la bloquer à cause d’un consommateur tiers.
En revanche, `--exclusive-maintenance` refuse avant build si le couple
wrapper/helper n’est pas compatible et attesté par la source.

## Proposition et application bornées

Sans option de maintenance, une source attestant l’outillage produit seulement
une simulation/proposition, sans tag ou suppression. Pour appliquer également le
lot admissible pendant une fenêtre coordonnée, ajouter explicitement :

```text
--exclusive-maintenance
```

Cette option exige `--from-export` ; elle est refusée par les chemins historiques.
L’administrateur atteste une fenêtre sans autre build, retag, pull, création de
consommateur ou suppression des images concernées. Le verrou LearnHarness ne
constitue pas un verrou universel du daemon Docker et ne bloque pas les autres
applications.

Le wrapper sélectionne des IDs complets qui remplissent **les deux** conditions :
présence non ambiguë dans les marqueurs du journal privé de cette invocation,
et absence de l’inventaire antérieur à ce build. Un simple diff global ou des
logs seuls ne donnent aucune autorité de suppression. Le helper
`proposeCleanupCandidates` conserve ensuite les références et dépendances selon
ses propres gardes ; seul son lot `planned` est transmis à `cleanupBuildImages`.
Le graphe de sécurité n’est pas réimplémenté par le wrapper.

Les images consommées par les conteneurs, l’IID final et les IDs complets ajoutés
avec `--protect sha256:…` sont explicitement protégés. Les tags, digests,
consommateurs arrêtés et dépendances restent également protégés par le helper.
Un refus interrompt la maintenance sans `force`, `prune`, suppression par ID ou
repli vers un nettoyage plus large. Le reçu de référence temporaire est écrit et
synchronisé sur disque avant que le helper puisse créer son tag.

## Reçus et échecs

Chaque invocation possède un dossier privé `0700` sous
`bootstrap/build-evidence/`, avec fichiers `0600` : journal intégral, reçu,
inventaires avant/après, IID final s’il existe, proposition et progression du
helper. Ils conservent le commit source, les hashes des outils et du tar, l’identité
du daemon, les IDs complets et les statuts. Les inventaires persistés ne contiennent
ni environnement ni configuration de compte des autres applications.

Le build et la maintenance ont des statuts distincts. Un build échoué peut faire
nettoyer uniquement son lot prouvé ; son code d’échec reste prioritaire. Si le
build réussit mais la maintenance est refusée, la commande retourne `2`, tout en
conservant son résultat et les preuves. Une interruption dont la fin du build
n’est pas confirmée ne déclenche aucun nettoyage. Une demande de signal reste
marquée `cancelRequested` même si Docker termine ensuite avec un code numérique,
y compris zéro : aucune maintenance n’est alors autorisée. Le CLI extérieur
relaie ce signal et attend son enfant `flock --no-fork`, qui conserve le verrou
jusqu’à sa fin. Il faut examiner son reçu,
comme les éventuelles références temporaires décrites dans le
[contrat du helper](../scripts/BUILD_IMAGE_CLEANUP.md).

Aucune image de version n’est sélectionnée pour être effacée par ce nettoyage.
Les profils, sauvegardes, volumes et conteneurs de services ne sont jamais touchés.
Aucune périodicité, rétention ou estimation d’espace récupéré n’est ajoutée.

## Vérification sans daemon

```sh
python3 -B -m unittest discover -s deploy/tests -p test_build_cleanup.py -v
node --check deploy/build-release.mjs
sh -n deploy/publish.sh
sh -n deploy/build-gateway.sh
```

Les fixtures utilisent le vrai helper avec un faux Docker en mémoire. Aucun build
Docker, accès SSH, suppression réelle ni interruption de service n’est exécuté.
