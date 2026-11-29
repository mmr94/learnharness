# Dimensionnement du mécanisme global de sauvegarde

Le helper `deploy/global-backup-space.py` et son patch sont installés depuis le
commit `764fccfaac7116b604e3a019f766977c62dabfee`. Ils corrigent le calcul
d’espace d’un script de sauvegarde tar existant. Leurs empreintes ont été
contrôlées en production. Ce document public décrit le contrat générique et ses
preuves ; les paramètres des autres applications restent hors du dépôt.

## Défaut du calcul brut

Additionner les `du -sk` des racines incluses ne dimensionne pas nécessairement
l'archive retenue : ce total peut compter caches, dépendances et fichiers déjà
exclus par le script. Il peut également oublier les exports préparés par un
hook dans un staging indépendant.

La correction réutilise les tableaux `tar_opts`, `includes` et `staging_includes`
déjà construits par le script. Elle ne relit pas la configuration et ne traduit
pas les motifs d'exclusion dans un autre langage. Aucune exclusion de donnée
supplémentaire n'est introduite.

## Contrat de dimensionnement

GNU tar effectue des passes vers `/dev/null` sans stocker d'archive durable.
Cette fonction de dimensionnement est décrite dans le
[manuel GNU tar](https://www.gnu.org/software/tar/manual/html_section/file.html).
Le helper transmet les options originales pour les sources. Le staging est
compté séparément, selon les options de l'ajout réel à l'archive : des exclusions
ou plafonds applicables aux seules sources ne sont pas étendus au staging.

Les en-têtes PAX, lorsqu'ACL/xattrs les impliquent, les blocs de fin et le padding
sont comptés. Le script appelant conserve son coefficient `1,15`, son contrôle
`df` et sa comparaison au seuil. Les commandes qui créent et ajoutent réellement
les membres, la destination, la rétention et les politiques existantes ne sont
pas modifiées par ce patch.

Le contrôle reste après la préparation du hook et la capture d'état, afin que
le staging à dimensionner existe déjà. Il n'est déplacé ni avant le hook ni
après la création de l'archive. Une variable `TAR_OPTIONS` non vide ou une option
source nouvelle et non reconnue fait refuser l'estimation ; le helper n'ignore
pas silencieusement une divergence d'options.

Les diagnostics restent fixes et ne reproduisent ni noms de fichiers ni sortie
de sous-processus. La sortie standard de la commande contient seulement le
nombre de Kio prévu. Aucun contenu de configuration ni identifiant de connexion
n'est transmis au helper.

Ce calcul n'est pas une réservation de place : des writers peuvent modifier les
sources ou l'espace disponible entre le dimensionnement et l'archivage. Les
exports qui exigent une cohérence doivent être préparés par leur propre hook.
Le dimensionnement ne fournit ni chiffrement ni protocole de restauration.

## Validation sur fixtures

Les 18 tests passent avec GNU tar dans un conteneur local sans réseau, avec le
dépôt monté en lecture seule et un répertoire temporaire borné. Ils comparent
les listes, types et contenus synthétiques des archives avant et après
dimensionnement, ainsi que la taille du tar réellement produit.

Les cas couvrent exclusions existantes, liste de fichiers dépassant un plafond
synthétique, staging non filtré, PAX/xattrs, liens, entrées dupliquées, noms
littéraux, staging ou sources seuls et passage des tableaux au CLI. Le test de
plafond utilise un fichier sparse synthétique de plus de 2 Gio, sans lire ni
archiver une telle quantité de données. Aucune donnée de production n'est
utilisée par cette suite.

```sh
docker run --rm --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges --memory 256m --cpus 1 \
  --tmpfs /tmp:rw,nosuid,size=32m \
  --mount type=bind,source="$PWD",target=/workspace,readonly \
  --workdir /workspace python:3.14-slim-bookworm \
  python3 -B -m unittest discover -s deploy/tests -p test_global_backup_space.py -v
```

Sur macOS, les tests GNU sont ignorés si seul bsdtar est présent. Les tests de
contrat restent exécutables localement. La syntaxe du patch est vérifiable sans
application avec `git apply --numstat deploy/global-backup-space.patch`.

## Installation et portée des preuves

L’installation administrative a conservé une copie privée de retour arrière et
vérifié le contexte exact du script avant application. Le helper installé et le
résultat du patch correspondent aux fichiers attendus. Le correctif ne change
que l’estimation ; la construction native de l’archive reste identique.

Une préparation globale réelle a réussi, puis l’archive distante complète de
9 668 362 331 octets a été relue en flux indépendant avec un SHA256 conforme au
reçu. Les deux fichiers LearnHarness extraits sont identiques à ceux ayant servi
à la restauration isolée vérifiée. Voir [GLOBAL_BACKUP.md](GLOBAL_BACKUP.md)
pour les preuves de couverture, restauration et installation.

La configuration courante, notamment ses choix de conservation, est préservée.
Aucun timer dédié ou chiffrement supplémentaire n’est ajouté. Le dry-run installé
ne pause aucun service et ne crée aucun fichier. Le premier passage planifié
après installation et une sauvegarde post-connexion IA restent à observer ; la
preuve de restauration porte sur le point antérieur à cette connexion.
