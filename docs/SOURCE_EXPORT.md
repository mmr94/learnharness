# Export de source depuis un commit vérifié

`deploy/export-source.py` prépare une archive locale à partir des seuls objets
Git d’un commit complet explicite. Il n’utilise ni le contenu du checkout, ni
rsync, ni un dossier personnel comme source. Il ne fait aucun transfert, build,
commit ou déploiement.

## Préparation et simulation

Après validation de la version et de son commit, depuis le dépôt :

```sh
python3 deploy/export-source.py \
  --commit "$SOURCE_COMMIT_SHA" \
  --output "$SOURCE_EXPORT_TAR" \
  --report "$SOURCE_EXPORT_REPORT" \
  --dry-run
```

Ces trois valeurs doivent être fournies explicitement. Le commit doit être son
SHA hexadécimal complet, de 40 ou 64 caractères ; une branche, `HEAD`, un SHA
abrégé ou un objet tag ne sont pas acceptés à sa place. L’outil vérifie
`git rev-parse <SHA>^{commit}` et exige que le résultat soit cet objet exact.

Les sorties doivent être de nouveaux fichiers `.tar` et `.json`, dans des parents
existants à des chemins canoniques. La simulation vérifie également le vrai flux
`git archive` et les contenus, mais ne crée ni archive, ni rapport, ni fichier de
staging. Après contrôle, retirer `--dry-run` publie les deux fichiers en mode
`0600`, sans remplacer un fichier ou lien existant.

## Origine et intégrité des membres

Le plan des membres vient de `git ls-tree` sur le commit vérifié. Seuls les noms
autorisés sont demandés à `git archive`, avec des pathspecs littéraux. Les blobs
filtrés ne sont donc pas reçus dans son flux. Tous les appels Git désactivent les
hooks avec `core.hooksPath=/dev/null` et les objets de remplacement avec
`--no-replace-objects` ; ils neutralisent les variables Git
héritées, les attributs globaux et la configuration globale/système. La récupération
paresseuse d’objets est désactivée : le commit et ses objets doivent être disponibles
localement. La date vient du commit brut lu par `cat-file`, avec vérification de
son hash, sans affichage de signature ni appel à un programme GPG configuré.

Chaque fichier reçu doit correspondre à un blob autorisé, avec son mode, sa taille
et son identifiant Git. L’outil recalcule le hash de l’objet `blob` pendant la
copie en flux. Le contenu modifié ou non suivi du checkout reste sans effet sur
l’export. Aucun fichier source n’est ouvert à partir d’un chemin de ce checkout.

Tous les membres autorisés doivent être présents. Un `export-ignore` qui retire
un fichier autorisé ou un `export-subst` qui en change les octets fait échouer
l’export. Ces fonctionnalités ne sont pas interprétées comme une autorisation de
publier un sous-ensemble différent. Les sous-modules Git autorisés sont également
refusés : l’outil ne parcourt ni ne récupère leur dépôt externe.

Les répertoires ancêtres implicites sont admis. Les symlinks doivent être relatifs,
confinés à l’export et pointer vers un membre autorisé ou son répertoire ancêtre.
Les chaînes sont résolues sans accès filesystem ; cycles, cibles filtrées,
traversées hors racine, liens physiques et fichiers spéciaux sont refusés.

## Filtrage strict

Les comparaisons de noms sensibles sont insensibles à la casse. Sont exclus :

- tout composant commençant par `.env`, y compris les modèles et exemples ;
- les composants `auth.json*`, `credentials.json*`, `*-credentials.json*` et
  `users.json*` ;
- tout composant `.git`, `.next`, `node_modules` ou `.sdk` ;
- les racines `data/`, `profile/`, `profiles/`, `accounts/`, `gateway-state/`,
  `private/`, `backups/`, `acme/`, `toolchain/`, `auth/`, `credentials/`,
  `captures/`, `raw-captures/`, `dist/`, `core-plugins/`, `.core-plugins-*/`,
  `.memory/`, `.fresh-data/` et `real-data-extraction/` ;
- les fichiers de racine `sessions.json*` et `handoffs.json*` ;
- la sortie générée `public/plugin-authoring/`.

Le code légitime sous `src/auth/`, les documents d’authentification et les
distributions Git suivies `examples/plugins/**/dist/` restent autorisés. Une
fixture telle que `tests/fixtures/sessions.jsonl` reste également présente : la
règle des fichiers de session vise seulement la racine.

## Bornes, publication et rapport

Les bornes techniques sont de 100 000 entrées, 256 Mio par blob, 2 Gio de données
source autorisées et 4 Gio de flux Git brut. La liste de pathspecs est bornée à
1 Mio, sous réserve de la limite d’arguments du système. Le processus Git a un
délai maximal de cinq minutes. Une version qui dépasse ces limites est refusée
explicitement ; aucun nettoyage de données locales n’est tenté.

Le tar filtré est écrit dans un staging privé voisin. Le statut final de
`git archive` est contrôlé après lecture complète de son flux, même si un préfixe
tar était valide. Un échec ne publie aucun résultat partiel. La publication est
exclusive et conserve les fichiers créés par un autre processus en cas de course.

Le rapport JSON contient le commit complet, le SHA-256 et la taille du tar,
les nombres de membres inclus, répertoires et symlinks, ainsi que les chemins Git
exclus et leurs motifs. Ces chemins proviennent du commit, jamais d’un inventaire
des données du Mac. La sortie standard annonce seulement le commit, le hash et
les compteurs ; aucun contenu de fichier privé n’est affiché.

L’étape de transfert doit attendre la réussite de la commande et la présence des
deux résultats. Le déploiement utilisera ensuite explicitement cette archive
vérifiée, après le signal de version prête ; ce script ne modifie pas
`deploy/publish.sh`.

## Tests isolés

```sh
python3 -B -m unittest discover -s deploy/tests -p test_source_export.py -v
```

Les tests créent de vrais dépôts Git temporaires, avec hooks désactivés, source
publique, sentinelles sensibles suivies et non suivies, checkout sale, symlinks
confinés et hostiles, attributs d’export et erreurs de pipeline. Ils vérifient les
permissions, les hashes et l’absence d’écrasement ou de publication partielle.
Aucun export du dépôt réel, accès SSH ou build n’est nécessaire à ces tests.
