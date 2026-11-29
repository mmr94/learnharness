# Copie chiffrée facultative vers le Mac

Cet outil est un **prototype alternatif non retenu**. L’utilisateur a choisi le
dispositif global existant du serveur, sans chiffrement supplémentaire. Son audit
est en cours ; couverture et restauration LearnHarness ne sont pas encore
prouvées. Voir [BACKUP_RESTORE.md](BACKUP_RESTORE.md).

Aucune configuration de production, archive privée réelle ou LaunchAgent n’a été
installé par ce client. Les commandes suivantes documentent seulement cette
alternative inactive ; la génération de clés reste décrite séparément dans
[MAC_BACKUP_SETUP.md](MAC_BACKUP_SETUP.md).

`deploy/mac-backup-pull.py` n’importe aucune clé GPG, ne déchiffre aucun fichier
et ne lit aucun profil pédagogique ni token IA/OAuth. Le Mac initie la connexion
vers `mmr@163.172.111.35`, port `31292`, avec `BatchMode=yes` et
`StrictHostKeyChecking=yes`. Aucun accès du serveur vers le Mac ni nouveau droit
SSH n’est ajouté.

## Configuration explicite

Le fichier doit porter un nom `.env.*`, être régulier, propriétaire uniquement
en mode `0600`, et être ignoré par Git. Les variantes `.env.example` et
`.env.*.example` sont refusées : elles échappent volontairement au gitignore du
dépôt. Tous les champs sont obligatoires, sans rétention, destination ou délai
par défaut :

| Champ | Contrat |
| --- | --- |
| `version` | Entier `1` |
| `remoteDirectory` | Chemin POSIX absolu du répertoire de sauvegardes explicitement approuvé, sans traversée ni chevauchement avec les profils/secrets/sources LearnHarness |
| `remoteReadMode` | Choix explicite `user` ou `sudo` |
| `destination` | Dossier Mac dédié existant, canonique, mode `0700`, appartenant à l’utilisateur ; distinct du trousseau de clés |
| `keepDaily`, `keepWeekly` | Rétention locale indépendante en jours UTC et semaines ISO distincts ; au moins une archive au total |
| `maxBytes` | Quota total du dossier, archives, métadonnées, statut et logs compris |
| `minFreeBytes` | Espace libre à conserver après réception |
| `timeoutSeconds` | Délai global de synchronisation explicite, entre 1 et 600 secondes |

Le mode `user` échoue proprement si les permissions serveur ne permettent pas la
lecture. Le mode `sudo` réutilise uniquement `sudo -n` déjà autorisé pour lancer
le programme statique `/usr/bin/python3 -I` : ce programme ne sort que les
métadonnées validées et les archives chiffrées du répertoire choisi. Il ne
modifie pas le moteur serveur, ses propriétaires de fichiers ou sudoers.

Le chemin distant est validé comme chemin POSIX, sans le résoudre sur macOS :
`/var/…` sur le serveur ne doit pas devenir `/private/var/…`. Les chemins locaux
doivent être canoniques ; utiliser notamment `/private/tmp/…` plutôt que l’alias
`/tmp/…` sur macOS.

Après validation des valeurs, préparer un **nouveau** fichier privé :

```sh
python3 deploy/mac-backup-pull.py render-config \
  --remote-directory CHEMIN_SERVEUR_APPROUVE \
  --remote-read-mode MODE_APPROUVE \
  --destination CHEMIN_MAC_CANONIQUE_APPROUVE \
  --keep-daily NOMBRE_APPROUVE --keep-weekly NOMBRE_APPROUVE \
  --max-bytes QUOTA_APPROUVE --min-free-bytes PLANCHER_APPROUVE \
  --timeout-seconds DELAI_APPROUVE \
  --output CHEMIN_CANONIQUE/.env.mac-backup-pull.json
```

Ces marqueurs ne sont pas une commande exécutable ni une politique suggérée.
Ajouter `--dry-run` valide le rendu sans créer de fichier. Une sortie existante
n’est jamais remplacée.

## Réception et conservation

```sh
python3 deploy/mac-backup-pull.py dry-run --config CHEMIN_PRIVE/.env.mac-backup-pull.json
python3 deploy/mac-backup-pull.py status --config CHEMIN_PRIVE/.env.mac-backup-pull.json
python3 deploy/mac-backup-pull.py sync --config CHEMIN_PRIVE/.env.mac-backup-pull.json
```

`status` et `dry-run` restent locaux : ni réseau ni mutation de fichiers. Le CLI
refuse les systèmes autres que macOS. Les tests peuvent exercer les fonctions
avec des transports synthétiques sans activer ce CLI.

Le protocole SSH est fixe, sans rsync ancien ni commande fournie par la
configuration. Tous les arguments distants sont échappés individuellement. Le
programme distant ne reconnaît que les noms
`learnharness-YYYYMMDDTHHMMSSZ-32hex.tar.zst.gpg` et leurs sidecars `.json`.
Schéma, date, release, taille, SHA-256, fichiers réguliers privés et absence de
liens sont vérifiés. Un préfixe OpenPGP de chiffrement à clé publique est exigé
avant émission et après réception ; l’authentification cryptographique complète
reste réalisée par GPG lors de la restauration.

Chaque archive arrive dans un draft privé. Taille et checksum doivent concorder
avant publication exclusive ; une archive déjà présente avec un contenu différent
fait échouer le cycle, sans écrasement. Une archive déjà correcte est conservée
et son sidecar manquant peut être réparé. Aucun profil, clé privée ou fichier
en clair n’est une source autorisée.

Le client choisit d’abord les candidats de rétention sur l’union des métadonnées
locales et distantes, puis reçoit seulement les candidats manquants, du plus
récent au plus ancien. Une longue rétention serveur n’oblige donc pas le Mac à
télécharger des archives qu’il supprimerait immédiatement, ni à les retélécharger
à chaque passage. Aucune archive locale n’est supprimée pour préparer la place.

La rétention Mac est appliquée uniquement après validation de la liste distante
complète et réception réussie des candidats, avec une liste distante non vide.
Une erreur réseau, un serveur vide, un quota
insuffisant ou une métadonnée invalide ne provoque aucune purge des archives
locales. Les fichiers inconnus restent disponibles pour inspection ; ils ne sont
jamais supprimés par la rétention. La dernière archive valide reste conservée.
Le quota n’est pas libéré en effaçant des sauvegardes existantes pour permettre
une nouvelle réception.

Le dossier doit rester dédié : ses entrées sont des fichiers privés réguliers,
pas des liens, des répertoires de clés ou des profils. Le statut privé
`.env.mac-backup-pull-status.json` expose seulement dates, compteurs et codes de
résultat. Les sorties SSH et les contenus de métadonnées ne sont jamais copiés
dans les logs.

## Interruption et reprise

Le client conserve un verrou `flock` pendant le cycle. Avant le premier octet
transféré, un journal privé mémorise le nom UUID du draft et son identité
périphérique/inode. SIGTERM/SIGINT ou expiration du délai déclenchent le nettoyage
du seul draft de l’opération. Après SIGKILL, le prochain `sync` prend le verrou
puis retire uniquement le draft dont l’identité correspond au journal, avant le
contrôle de quota. Un fichier remplacé n’est pas supprimé.

Cette récupération des fichiers temporaires ne touche jamais les archives
publiées, même si le serveur est vide. Un crash entre publication exclusive et
retrait du draft conserve l’archive publiée ; le sidecar est réparé lors d’un
prochain cycle distant sain. La fenêtre entre création du draft vide et écriture
du journal peut laisser un fichier vide non référencé, sans consommation de
quota significative ; une inspection administrative peut le retirer.

## LaunchAgent : préparation seulement

```sh
python3 deploy/mac-backup-pull.py render-agent \
  --config CHEMIN_PRIVE/.env.mac-backup-pull.json \
  --python CHEMIN_CANONIQUE_DU_PYTHON \
  --interval-seconds INTERVALLE_APPROUVE \
  --output CHEMIN_DE_STAGING/nouveau-agent.plist
```

L’intervalle est obligatoire. Le plist contient `RunAtLoad`, `StartInterval`,
des arguments absolus, un umask `0077` et des logs dans le dossier privé de copie.
Il ne contient ni `KeepAlive` ni détection réseau. Si le Mac dort ou perd le
réseau, une nouvelle tentative attend le prochain intervalle après le réveil
ou le rétablissement réseau ; aucun déclenchement réseau instantané n’est promis.

Le binaire Python explicite doit être un vrai interpréteur compatible, Python
3.9 ou supérieur avec les capacités standard requises. Un court test isolé
vérifie cela avant le rendu ; un simple exécutable comme `/bin/echo` est refusé.
Ce test ne lance ni SSH ni LaunchAgent.

Le rendu refuse les dossiers d’installation `~/Library/LaunchAgents`,
`/Library/LaunchAgents`, `/Library/LaunchDaemons` et leurs variantes système ou
alias. Aucun appel `launchctl`, installation, démarrage ou activation n’existe
dans cet outil. `--dry-run` ne crée pas de plist. L’installation éventuelle sera
une étape séparée après validation utilisateur et essais réels.

## Vérification isolée

```sh
python3 -B -m unittest discover -s deploy/tests -p test_mac_backup_pull.py -v
```

Les fixtures utilisent de faux transports SSH et des octets chiffrés synthétiques,
jamais une archive de production. Elles couvrent checksums, conflits, chemins et
liens dangereux, quota, rétention non destructive, statut sans contenu arbitraire,
SIGTERM, SIGKILL et reprise, ainsi que rendu du LaunchAgent sans activation.
