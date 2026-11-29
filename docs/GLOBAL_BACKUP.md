# Intégration LearnHarness à la sauvegarde globale

Cette intégration est **installée et vérifiée en production**, depuis le commit
`764fccfaac7116b604e3a019f766977c62dabfee`. Elle réutilise le job global existant,
sans nouveau timer ni chiffrement LearnHarness. Une préparation globale réelle,
la réception distante de son archive et une restauration isolée ont été vérifiées.
Le premier passage planifié suivant l’installation reste à observer. Les anciens
outils de sauvegarde dédiée et de copie Mac restent inactifs.

## Contrat avec le mécanisme existant

Le cron serveur existant exécute `/root/server-backup/server-backup.sh` selon sa
configuration en place. Avant raccordement, son `BEFORE_HOOK` appelait
`/root/server-backup/before_backup.sh`, avec `HOOK_FAILURE=abort`. Ce hook fait
déjà ses copies de bases ; il reste inchangé, octet pour octet. Le wrapper installé
provient de `deploy/global-backup-before.example` : il appelle
l’original fixe, attend sa réussite, puis appelle le helper LearnHarness. En
dry-run, il ne lance aucun dump et relaie seulement le no-op du helper.

La valeur `BEFORE_HOOK` installée est :

```sh
BEFORE_HOOK="/root/server-backup/before_backup_learnharness.sh"
```

Le wrapper s’appuie sur les variables transmises par le job :

| Variable | Utilisation |
| --- | --- |
| `BACKUP_STAGING_DIR` | Répertoire privé existant `/var/backups/server-backup/staging.<identifiant>` en `0700` |
| `BACKUP_MODE_NAME` | Doit être le mode `history` du contrat constaté |
| `BACKUP_DRY_RUN` | `yes` entraîne zéro pause et zéro fichier créé ; `no` autorise la préparation du snapshot |
| `BACKUP_WORK_DIR`, `BACKUP_SERVER_NAME` | Inchangées, non réinterprétées par l’adaptateur |

Le résultat publié dans le staging est :

```text
learnharness/
  state.tar       # TAR clair, mode 0600
  manifest.json   # taille et SHA256 du TAR et de son manifeste interne, mode 0600
```

Le TAR est opaque pour les exclusions de l’archive globale. Les matériaux nommés
`*.tmp`, `*.log`, `.env`, `yarn.lock`, `*.pyc` ou `__pycache__/` restent donc
complets à l’intérieur. L’append du staging existant n’applique d’ailleurs ni les
exclusions des sources live ni leur limite de taille par fichier. **Le plafond de
taille des sources live ne s’applique pas au snapshot.**

La copie cohérente utilise le budget d’espace libre effectivement mesuré :
estimation conservatrice avant pause, nouvelle mesure après arrêt des writers,
puis contrôle pendant chaque écriture. Si la copie complète ne tient plus,
l’opération échoue sans omission et reprend les unités. La taille des métadonnées
est bornée à 64 Mio et leur nombre à 100 000 entrées ; un dépassement est un refus
explicite, jamais une sélection de données. Le contrôle de place final de la
sauvegarde globale et ses coefficients restent ceux du mécanisme existant.

`state.tar` contient des secrets et des données pédagogiques en clair. Sa
confidentialité dépend du staging privé et du mécanisme global choisi. Cet
adaptateur n’ajoute ni GPG, ni clé, ni compression, ni transport, ni timer, ni
rétention. Il n’invoque aucun fournisseur IA.

## Couverture complète du live remplacé

Le manifeste interne liste chaque fichier et répertoire avec type, taille,
SHA256 des fichiers, mode, UID, GID et date. Il classe chaque enfant immédiat de
`/var/www/learnharness`. Une racine non reconnue fait échouer l’opération avant
la pause ; elle ne peut pas être omise silencieusement.

| Racines intégralement couvertes | Contenu préservé |
| --- | --- |
| `profile/`, `profiles/` | Tous les profils, y compris comptes désactivés et profils orphelins ; cours, graphe, sources, fiches, générations, checkpoints, révisions, FSRS, plugins et matériaux |
| Racines des profils | `auth.json`, credentials IA propres à l’application, `.env.study-reminders.json`, `.env.study-webpush` et autres fichiers privés |
| `accounts/` | Registre et hachages des comptes |
| `gateway-state/` | État de passerelle, hors la seule arborescence d’autorités éphémères validée ci-dessous |
| `private/` | Garde réseau, **tous** les `source-exports/`, **tous** les `upgrade-points/`, dont tout `phase2-profile/` pouvant contenir une donnée unique |
| `deploy/` | Opérations réellement installées, descripteurs `users/`, vhosts `user-hosts/`, code et bytecode éventuel |
| `releases/`, `bootstrap/`, `toolchain/` | Conservation intégrale : aucune reproductibilité historique n’est supposée ; les modifications anciennes restent sauvegardées |
| `acme/` | Conservation intégrale, y compris un éventuel matériau mal rangé ; les vraies clés TLS restent du périmètre global `/etc/letsencrypt` |
| `current-release.txt` | Version active |
| Trois unités hôte | Runtime, passerelle et garde, sous `system/units/` dans l’artefact |

Les **seules** omissions sont énumérées dans le manifeste :

- Les quatre verrous de racine `.certificate-provision.lock`,
  `.network-guard.lock`, `.deployment.lock`, `.release-update.lock`.
- Le verrou exact `accounts/users.json.lock`.
- Le journal propre `private/global-backup-pause.json`.
- `gateway-state/account-status/`, exclusivement réservé aux leases. L’arbre doit
  contenir uniquement des répertoires d’identifiants valides, les fichiers privés
  `.env.authority.json` et leurs temporaires atomiques reconnus. Un fichier
  inconnu, par exemple une note utilisateur, provoque un refus au lieu d’être omis.

Il n’existe aucune exclusion générale de suffixe dans les profils, points
historiques ou opérations. Les liens symboliques, liens physiques et fichiers
spéciaux sont refusés plutôt que suivis. Les sources ne sont jamais réduites pour
respecter un budget.

Le rapport public de l’export actif doit avoir été vérifié puis installé par
l’administrateur sous :

```text
private/source-exports/<version-active>.json
```

Son parent est privé, son fichier régulier en `0600`. Le hook vérifie commit
complet, SHA256, taille et `dryRun: false`. L’image applicative de la version
active doit porter une révision identique. Les identifiants exacts de toutes les
images constatées sont enregistrés ; le commit actif n’est pas attribué à une
ancienne image. Aucune provenance de la phase initiale n’est fabriquée. Son
absence fait refuser la copie avant toute pause.

## Cohérence et reprise

La pause prend les verrous dans l’ordre version (`flock`), comptes (`O_EXCL`
compatible avec le CLI), puis déploiement (`flock`). La transaction de release
conserve son verrou de comptes même lorsqu’elle relâche temporairement les
verrous de version/déploiement : les deux opérations ne peuvent donc pas se
chevaucher normalement.

Le contrôleur vérifie les noms, étiquettes, montages et supervision des seuls
conteneurs LearnHarness. Il arrête l’unité de passerelle puis **toutes** les
unités de runtimes précédemment actives, même si leur compte est désactivé. Il
ne désactive aucune unité. Les workers de génération/checkpoints/plugins et
notifications sont inline dans le processus du profil ; ils s’arrêtent avec
leur unité. Aucun socket Docker n’est confié à une application.

Après l’arrêt, l’inventaire est refait. Les fichiers sont hachés puis leur
identité est recontrôlée pendant la lecture. Les identités, modes, propriétaires,
ctime et mtime des répertoires sont vérifiés **avant et après** la construction
TAR ; la classification de la racine est également recontrôlée. Une addition,
suppression ou un déplacement pendant la copie fait refuser la publication.

Les runtimes puis la passerelle sont repris, et leur santé attendue, avant de
rendre visible `staging/learnharness/` et de retourner au hook global. Les autres
applications ne sont ni arrêtées ni redémarrées. Le délai de travail est borné à
600 secondes, avec un budget global supplémentaire maximal de 45 secondes pour
la reprise ; une reprise incomplète conserve un journal privé et le même verrou.

SIGTERM/SIGINT et erreurs ordinaires déclenchent la reprise. Après SIGKILL, la
commande administrative explicite est :

```sh
sudo -n python3 -I -B /var/www/learnharness/deploy/global-backup-hook.py recover
```

Elle vérifie que l’ancien PID/start/boot n’est plus vivant, adopte exactement le
même verrou (dev/inode/ctime/taille/mode), actualise le propriétaire du journal et
ne reprend que la liste des unités qui étaient actives. Une récupération
interrompue peut elle-même être reprise. Le nettoyage de la copie partielle est
secondaire : une copie remplacée n’est pas supprimée et la disparition du staging
par le nettoyage du job global n’empêche pas la reprise des services.

Une coupure entre l’acquisition initiale du verrou et l’écriture du journal, ou
entre suppression du journal et retrait final du verrou, peut laisser un verrou
sans journal. Dans ces fenêtres, les services ne sont pas encore arrêtés ou sont
déjà sains ; une inspection administrative reste nécessaire. Aucun verrou inconnu
n’est supprimé sur simple critère d’ancienneté.

## Règle d’exclusion du live installée

L’artefact cohérent devient la seule source de restauration LearnHarness. La
copie live `/var/www/learnharness/` ne doit pas être présentée comme une seconde
sauvegarde cohérente. La règle installée exclut **ce seul arbre**, jamais le
staging global ni les autres applications. Pour des membres TAR relatifs à `/`,
les motifs GNU tar sont :

```text
var/www/learnharness
var/www/learnharness/*
```

Ces deux lignes ont été ajoutées à la valeur multiligne existante
`EXCLUDE_PATTERNS`, sans modifier ses autres lignes. Le mécanisme existant
construit lui-même les variantes avec et sans slash initial. La couverture, la
copie complète et la restauration isolée ont été contrôlées avant installation.
`HOOK_FAILURE=abort` reste actif pour qu’une copie LH refusée ne produise pas
un global trompeur.

## Restauration isolée et autorités

Après extraction administrative du snapshot depuis une archive globale
sélectionnée et vérifiée :

```sh
sudo -n python3 -I -B /var/www/learnharness/deploy/global-backup-hook.py restore \
  --snapshot /DOSSIER_PRIVE/learnharness \
  --target /DOSSIER_PRIVE/nouvelle-restauration
```

La cible doit être nouvelle, hors du live et hors de l’entrée. Les en-têtes TAR
sont bornés avant lecture des extensions de noms ; traversées de chemins, liens,
fichiers spéciaux, doublons et métadonnées incohérentes sont refusés. Le SHA256 du
TAR, celui du manifeste interne et tous les fichiers sont vérifiés. La place
libre nécessaire est contrôlée. Aucun fichier restauré n’est exécuté.

Les UID/GID et modes archivés sont conservés strictement, avec `chown` si
nécessaire. Des privilèges insuffisants font refuser la restauration, sans cible
publiée ; aucun remappage implicite n’est proposé. Les trois seules adaptations
intentionnelles avant publication sont :

1. Incrémenter `sessionVersion` de tous les comptes, activés et désactivés, avec
   validation de schéma/identités/ports/scrypt et refus des dépassements.
2. Vider sessions et handoffs.
3. Recréer les leases vides. Leurs autorités seront réémises par la passerelle.

Les credentials IA, VAPID, historiques et FSRS des profils ne changent pas. Les
anciens appareils Push sont invalidés par la rotation d’autorité. Le rapport de
restauration indique `ownershipPreserved`, `accountAuthoritiesRotated` et
`productionActivated: false`. L’activation de ces dossiers en production exige
une procédure d’administration séparée ; ce CLI ne remplace jamais le live.

## Validation et état réel

```sh
python3 -B -m unittest discover -s deploy/tests -p test_global_backup_hook.py -v
```

Les fixtures couvrent profils désactivés/orphelins, phase2-profile unique,
historiques modifiés, matériaux `.tmp`/`.log`/`.env`, bytecode, auth, FSRS,
rotation d’autorités, modes/UID/GID, provenance manquante, espace insuffisant,
racine inconnue, erreur d’arrêt/écriture, SIGTERM et double SIGKILL/recover. Elles
vérifient aussi la reprise après disparition du staging global et le refus d’une
source changeante ou d’un TAR hostile. Les contrôleurs système sont simulés ;
aucun service de production n’est arrêté par cette suite. Sur macOS uniquement,
l’identité des processus de fixture est fournie par un adaptateur natif vérifié ;
l’identité de production reste celle de `/proc` Linux.

Les fixtures sont distinctes des preuves réelles obtenues le 29 novembre 2026 :

- Une préparation globale candidate a réussi avec le mécanisme natif. Les deux
  fichiers LearnHarness extraits de l’archive globale sont identiques octet pour
  octet à ceux de la restauration contrôlée.
- L’archive globale de **9 668 362 331 octets** a été relue intégralement à distance
  par un flux indépendant en lecture seule. Son SHA256 est
  `0e91ac462b849f29cc7a0fa18e5e6ce5736a69111acd176ca92881c3972cd2c8`,
  identique au reçu attendu ; cette vérification n’a écrit aucune archive locale
  ni modifié la destination distante.
- La restauration isolée vérifie **8 104 entrées : 7 231 fichiers et 873
  répertoires**, leurs empreintes, UID/GID et modes. Les autorités des trois
  comptes sont renouvelées ; sessions, handoffs et leases ne sont pas réactivés.
  Un conteneur jetable de l’image applicative issue de `2adb8138`, sans réseau,
  valide le cours conservé et les trois plugins activés depuis le seul profil
  restauré. Aucun service restauré n’a été activé en production.
- L’installation finale vérifie les empreintes et permissions, le wrapper
  original appelé exactement une fois avant LearnHarness et l’estimation de la
  sélection réelle. Seuls le raccordement du hook et les deux exclusions du live
  changent dans la configuration ; ses autres valeurs courantes sont conservées.
  Le cron et les étapes existantes restent inchangés.
- Le dry-run installé retourne zéro pause et zéro fichier créé, sans stderr.
  Le runtime propriétaire conserve son conteneur, PID, démarrage et image ; la
  passerelle reste active avec le correctif de connexion précédemment autorisé.

Ces preuves portent sur le point préparé **avant la connexion ChatGPT réussie**.
Aucune nouvelle sauvegarde post-connexion ni exécution planifiée après cette
installation n’est encore prouvée. Aucun reboot global n’a été réalisé. Les
paramètres et rapports opérationnels privés restent hors du dépôt.
