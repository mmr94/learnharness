# Moteur de sauvegarde chiffrée et restauration isolée

Ce moteur GPG est un **prototype alternatif non retenu**. L’utilisateur a choisi
le dispositif global déjà présent sur le serveur, sans chiffrement supplémentaire.
Son audit est en cours ; couverture et restauration LearnHarness ne sont pas
encore prouvées. Voir [BACKUP_RESTORE.md](BACKUP_RESTORE.md).

Le prototype reste livré sans clé de production, configuration ni timer activé.
`deploy/backup-config.example.json` contient volontairement des valeurs `null` ;
les commandes ci-dessous documentent uniquement cette alternative inactive.

## Configuration obligatoire

Le fichier JSON privé doit être un fichier régulier en mode `0600`. Tous les
champs ci-dessous sont obligatoires ; aucun défaut ne complète une politique
incomplète.

| Champ | Contrat |
| --- | --- |
| `root` | Exactement `/var/www/learnharness` pour le CLI |
| `destination` | Répertoire absolu existant en `0700`, explicitement choisi, sans lien symbolique ni chevauchement avec profils, secrets, sources et chemins publics |
| `recipientFingerprint` | Empreinte GPG complète de 40 ou 64 caractères hexadécimaux ; pas une adresse ou un identifiant court |
| `gnupgHome` | Répertoire GPG privé en `0700` ; sauvegarde : clé publique uniquement ; restauration : clé privée détenue par l’administrateur |
| `keepDaily`, `keepWeekly` | Nombres entiers explicites ; au moins une sauvegarde conservée au total |
| `maxBytes` | Quota total du répertoire de sauvegardes, archives et métadonnées comprises |
| `minFreeBytes` | Plancher d’espace disque libre qui doit rester disponible |
| `maxRestoreBytes` | Taille totale maximale des fichiers déchiffrés ; en-têtes d’archive également bornés |
| `timeoutSeconds` | Délai global d’opération, de 1 à 600 secondes ; la reprise dispose d’un budget global supplémentaire maximal de 45 secondes |

Les dossiers et clés sont préparés séparément, après validation humaine de leur
emplacement et de leur garde. Le moteur ne génère aucune clé et ne réutilise pas
un trousseau personnel. GPG, zstd, Python 3 et, pour les opérations serveur,
systemd/Docker doivent être disponibles.

## Commandes

Depuis le serveur, uniquement avec une configuration complète approuvée :

```sh
python3 deploy/backup.py dry-run --config /var/www/learnharness/private/backup.json
python3 deploy/backup.py backup --config /var/www/learnharness/private/backup.json
python3 deploy/backup.py recover --config /var/www/learnharness/private/backup.json
```

`dry-run` vérifie la configuration, le destinataire public, les conteneurs et les
bornes disque. Avant toute pause, un chiffrement GPG d’entrée vide vers le puits
local vérifie avec les mêmes arguments que le flux réel que le destinataire est
utilisable, y compris expiration, révocation et sous-clés liées. Le flag de
désactivation locale est refusé explicitement, car le mode de confiance GPG
utilisé pour une empreinte choisie peut autrement l’ignorer.
Aucune donnée utilisateur n’est lue par ce probe. Il ne stoppe aucun service et
ne produit aucune archive. La liste
des services est déduite des conteneurs portant les étiquettes LearnHarness
attendues et des unités systemd correspondantes, sans se limiter aux comptes dont
la connexion est active. Un runtime d’un compte désactivé peut encore avoir un
worker en cours ; il participe donc à la pause s’il était actif.

La passerelle doit être `learnharness-gateway.service`, conteneur
`learnharness-account-gateway`, étiquette `learnharness.gateway=accounts`. Les
runtimes doivent porter `learnharness.user=<id>`, conserver leur profil dédié et
n’avoir que leur éventuelle feuille d’autorité en lecture seule. Aucun socket
Docker ni volume d’un autre compte n’est accepté. Les conteneurs doivent être
supervisés par systemd, avec politique Docker `restart: no`.

La sauvegarde prend les verrous dans l’ordre version, registre de comptes
(`O_EXCL`, compatible avec le CLI existant), puis déploiement. Elle mémorise les
seules unités actives, arrête la passerelle puis les runtimes, sans modifier leur
état `enabled`. Les workers de notifications intégrés au processus applicatif
s’arrêtent avec leur runtime. La reprise démarre les runtimes avant la passerelle
et attend leur santé dans un budget global, pas un délai par compte.

La pause peut interrompre une génération IA active. Le moteur ne rejoue aucun
appel de modèle : les exécutions interrompues doivent rester explicites dans
l’application. Le choix de l’horaire creux appartient à la politique encore à
valider ; aucun drainage implicite des sessions n’est ajouté.

## Contenu et publication

L’archive contient `profile/`, `profiles/`, `accounts/`, `gateway-state/`, les
fichiers privés du garde réseau, `deploy/`, la version active et les unités
LearnHarness installées. Les unités de sauvegarde sont incluses si elles sont
installées. Les dépendances, images Docker et sources de chaque release sont
reproductibles et ne sont pas dupliquées ; le manifeste chiffré conserve les noms
et identifiants des images constatées. Les certificats TLS peuvent être réémis
par le provisioning HTTP-01 ; leurs clés privées ne sont pas extraites de
`/etc/letsencrypt` par ce moteur.

Seuls les verrous administratifs explicitement reconnus sont exclus. Un fichier
utilisateur tel que `yarn.lock` reste sauvegardé. Les leases éphémères
`gateway-state/account-status/` et les sorties Python `deploy/**/__pycache__/`
ne sont pas archivées. Les liens symboliques, liens physiques et fichiers
spéciaux font échouer la sauvegarde au lieu d’élargir son périmètre.

Le flux tar est produit en mémoire et envoyé à zstd puis GPG, sans archive en
clair sur disque. Le statut de chaque processus est vérifié. Les fichiers sont
hachés et leur identité est contrôlée pendant la lecture. Le snapshot stable est
recontrôlé après l’arrêt des writers, avant le chiffrement. La taille du flux
chiffré et l’espace libre sont bornés pendant l’écriture. Un fichier `.part`
privé n’est publié qu’après réussite du flux et reprise saine des services.

Une métadonnée privée contient la taille et SHA-256 de l’archive chiffrée. La
rétention sélectionne les sauvegardes les plus récentes de jours UTC et de
semaines ISO distincts, puis retire seulement les archives reconnues dont la
métadonnée et le checksum concordent. Elle ne supprime jamais une archive
existante pour faire de la place à la nouvelle avant sa réussite. Une politique
qui ne tient pas dans le quota échoue donc avant la pause ; il faut alors revoir
explicitement le quota ou la politique. Les fichiers inconnus et archives non
vérifiables restent disponibles pour inspection administrative.

GPG protège la confidentialité et détecte les altérations du ciphertext. Ces
archives ne sont pas signées par une clé privée de production présente sur le
serveur : la provenance repose sur la destination privée administrée et le
choix explicite de l’archive à restaurer. Une copie sur le même disque ne protège
pas contre la perte du serveur ; une copie externe et une seconde garde de la
clé doivent être décidées séparément.

## Interruptions et reprise

Avant le premier arrêt, `private/backup-pause.json` mémorise les unités exactes,
le PID, son instant de démarrage, l’identifiant de boot Linux et l’identité du
verrou du registre : périphérique, inode, ctime, taille et mode. Il mémorise aussi
le seul draft chiffré appartenant à cette opération, avec son nom UUID et son
identité de fichier. Les signaux SIGTERM/SIGINT et le délai global entraînent une
reprise dans `finally`. Un échec de reprise conserve journal et verrou.

Après SIGKILL ou coupure, `recover` refuse un propriétaire encore vivant ou un
verrou différent. Il adopte le même inode orphelin, sans supprimer/recréer le
verrou, met à jour l’identité du propriétaire du journal, puis reprend seulement
les services précédemment actifs. Une interruption de `recover` reste donc
récupérable par un nouvel appel. Le draft est retiré seulement si son identité
correspond toujours ; un fichier remplacé par un administrateur n’est pas
supprimé. Le nettoyage non essentiel du draft ne conditionne pas le démarrage
des services. Les états `enabled` ne sont pas modifiés.

Il existe une fenêtre avant la création du journal, entre la prise du verrou et
la pause : aucun service n’est encore arrêté. Une interruption dans cette fenêtre
peut laisser un verrou sans journal et requiert une inspection administrative ;
le moteur n’efface jamais un verrou inconnu sur simple critère d’ancienneté.
Une coupure après publication mais avant sa métadonnée peut laisser une archive
chiffrée non reconnue ; elle n’est pas supprimée automatiquement. Le reboot normal
réactive les unités préalablement `enabled`, mais ne remplace pas la vérification
du journal. Ne pas lancer un reboot ou une opération Docker concurrente pendant
la sauvegarde.

## Restauration isolée

Sur le Mac qui détient la clé, avec un fichier de configuration privé dont
`gnupgHome` désigne son trousseau dédié :

```sh
python3 deploy/backup.py restore --config /CHEMIN_PRIVE/restore.json \
  --archive /CHEMIN_PRIVE/archive.tar.zst.gpg \
  --target /CHEMIN_PRIVE/nouvelle-restauration
```

Les chemins de référence du serveur n’ont pas besoin d’exister sur le Mac.
L’archive, le trousseau et la destination réelle doivent être des chemins absolus
sans composant symbolique ; sur macOS, utiliser le chemin canonique plutôt que
l’alias `/tmp`. La destination doit être nouvelle et hors du déploiement actif,
du stockage des sauvegardes et du trousseau.

Le déchiffrement s’effectue vers un staging privé voisin. Traversées de chemins,
liens, doublons, fichiers spéciaux, en-têtes démesurés, taille totale excessive,
checksums incorrects et ciphertext corrompu sont refusés. Aucun fichier restauré
n’est exécuté. Le staging n’est renommé vers la cible qu’après authentification
GPG, décompression et comparaison de tous les fichiers au manifeste. Les modes
restaurés sont renforcés : dossiers `0700`, fichiers propriétaire uniquement,
avec conservation du bit exécutable propriétaire.

Avant publication, sessions et handoffs sont vidés, les leases sont recréées
vides et `sessionVersion` est incrémenté pour **tous** les comptes archivés,
activés comme désactivés. Les schémas, identités, ports uniques, hachages scrypt
et entiers bornés sont vérifiés ; un compteur à sa limite fait échouer la
restauration. Cela invalide aussi les bindings Push liés à une ancienne autorité.
Les fichiers de connexion IA des profils et les hachages des mots de passe ne
sont pas changés. `RESTORE_REPORT.json` indique notamment
`accountAuthoritiesRotated` (nombre), `sessionsRevoked: true` et
`productionActivated: false`.

Ce CLI ne remplace jamais un profil de production et ne démarre aucun runtime
restauré. L’activation ultérieure requiert une procédure administrateur séparée :
compatibilité de version/images, registre, garde réseau, montages, certificats et
sauvegarde de l’état courant avant tout remplacement.

## Tests hors production

```sh
python3 -B -m unittest discover -s deploy/tests -p test_backup.py -v
```

Les tests utilisent de vrais GPG/zstd et une clé éphémère dédiée supprimée en fin
de suite. Le contrôleur systemd/Docker est remplacé par un adaptateur de fixture.
Ils couvrent roundtrip, révocation des autorités, ciphertext altéré, archives
hostiles, quota, rétention, échec de chaque étage du pipeline, SIGTERM, SIGKILL
avec verrou résiduel et SIGKILL pendant la récupération elle-même. La restauration
CLI est exercée sans racine serveur présente sur le Mac. Sur macOS, l’identité de
processus des fixtures utilise seulement l’API native libproc (layout vérifié
contre les headers SDK) ; le moteur de production pause/recovery est Linux-only.
