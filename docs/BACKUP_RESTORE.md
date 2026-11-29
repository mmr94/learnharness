# Sauvegarde et reprise — dispositif global retenu

Décision utilisateur du 29 novembre 2026 : utiliser le mécanisme de sauvegarde
déjà présent sur le serveur, sans ajouter de chiffrement propre à LearnHarness.
Son audit est en cours, en lecture seule. **La couverture de LearnHarness et sa
restauration ne sont pas encore prouvées.** La politique des autres applications
ne sera pas modifiée pour cette intégration.

Aucune clé GPG de production, sauvegarde périodique dédiée, copie Mac ou
LaunchAgent LearnHarness n’a été activé. Les outils GPG/Mac conservés dans le
dépôt sont un prototype alternatif non retenu, pas un choix utilisateur encore
attendu.

## Ce que l’audit doit établir

L’inventaire porte sur les unités, timers, cron et scripts existants, leur
périmètre, destination, rétention et derniers résultats. Les secrets et les
données des autres applications ne sont pas affichés. La présence d’un timer ou
d’une sauvegarde SQL ne suffit pas à établir la protection de LearnHarness.

LearnHarness stocke principalement des fichiers :

| Périmètre requis | Données |
| --- | --- |
| `profile/` et `profiles/<id>/` | Cours, graphe, fiches, état FSRS, réglages, extensions, supports, `auth.json` et credentials IA propres à chaque profil |
| `accounts/users.json` | Comptes et hachages de mots de passe |
| Configuration d’exploitation | Version active, descripteurs de runtimes, garde réseau et unités LearnHarness |
| État éphémère | Sessions, handoffs et leases ne doivent pas être réactivés lors d’une restauration |

L’intégration minimale utilisera le point d’extension du dispositif global qui
sera effectivement constaté. Sa destination, son horaire et sa rétention seront
rapportés depuis la configuration existante ; aucun remplacement de politique
n’est supposé. Un service de réplication d’une autre application était déjà en
échec au premier inventaire : son lien avec le mécanisme global reste à établir,
sans modification aveugle.

## Cohérence et restauration à valider

Une copie de profil doit arrêter ses seuls writers LearnHarness sous les verrous
d’administration, puis reprendre uniquement les services précédemment actifs.
Les workers de notifications sont dans le processus applicatif et suivent cette
pause. Les arrêts ne modifient pas l’état `enabled` des unités. Une génération IA
en cours peut être interrompue ; le mécanisme de copie ne rejoue aucun appel IA.

L’adaptation globale devra fournir une reprise en cas d’erreur et une preuve de
copie cohérente, puis un exercice de restauration isolée sans toucher au profil
propriétaire. Les permissions et UID des profils, l’absence de mélange entre
comptes et la présence de leurs réglages/authentifications devront être vérifiées.
Les sessions, handoffs et leases restaurés seront vidés, et `sessionVersion`
incrémenté pour tous les comptes restaurés afin d’invalider les anciens bindings
Push. Cette rotation ne modifie pas les tokens IA des profils.

Ces exigences ne sont pas encore une validation du dispositif global. Les tests
de chiffrement/restauration déjà réalisés concernent seulement l’ancien prototype
GPG, avec des fixtures et un conteneur jetable sans réseau ; ils ne prouvent pas
la couverture ou la restauration par les sauvegardes existantes.

## Point privé de mise à jour

La livraison applicative utilise séparément un point temporaire cohérent du
profil, des opérations et des unités, sous `private/upgrade-points/`, en mode
`0700`. Il reste privé sur le serveur, sans chiffrement supplémentaire, sans
publication ni purge automatique. Il protège le rollback de la bascule ; il ne
constitue pas une sauvegarde périodique ni une preuve de sauvegarde globale.
Voir [PHASE2_RELEASE.md](PHASE2_RELEASE.md).

La passerelle dispose déjà d’une unité systemd dédiée et de `restart: no` côté
Docker. Sa migration a conservé le PID du runtime propriétaire et la session
HTTPS existante ; seule l’écoute `127.0.0.1:4110` est admise. Voir
[GATEWAY_SERVICE.md](GATEWAY_SERVICE.md).

## Inventaire de capacité

Le serveur utilise `/dev/md1p1`, ext4. Le dernier préflight relève environ
31,4 Gio libres sur 227 Gio, et 27 % des inodes utilisés. Le profil propriétaire
occupe 68 Kio ; les anciens profils synthétiques privés conservés occupent
132 Kio, les comptes 8 Kio, l’état de passerelle 12 Kio et la configuration privée
réseau 12 Kio. Ces chiffres sont un inventaire, pas une politique de rétention.

Pour les constructions, une réserve de 10 Gio laisse environ 21,4 Gio disponibles.
Aucun nettoyage n’est nécessaire à ce stade. Les images stables `587cdb6f16e4`,
`f059f1ff8b53` et `9c2aa4dc2d8c` restent conservées. Un seul conteneur de build
arrêté est attribué avec certitude à cette installation : `892ee87c48cf`, sans
montage, avec environ 440 Mio inscriptibles. Aucun de ces objets n’a été supprimé ;
aucun `docker prune` global n’est prévu.

## Prototype alternatif non retenu

Les outils suivants restent disponibles comme référence testée, sans activation :

- [BACKUP_ENGINE.md](BACKUP_ENGINE.md) : moteur GPG paramétré et restauration isolée ;
- [MAC_BACKUP_SETUP.md](MAC_BACKUP_SETUP.md) : préparation de clés dédiée au Mac ;
- [MAC_BACKUP_PULL.md](MAC_BACKUP_PULL.md) : copie chiffrée et LaunchAgent de staging.

Aucune commande de ces prototypes ne doit être interprétée comme l’intégration
retenue au dispositif global. Aucun export privé réel ni clé de production n’a
été créé pendant leurs tests.

## Préparation du reboot

Docker, Nginx, le garde, la passerelle et le propriétaire sont actifs. Les unités
LearnHarness passent `systemd-analyze verify` ; SSH est activé par `ssh.socket`.
Une baseline privée des conteneurs existe pour comparaison. Les anciennes unités
synthétiques sont désactivées, sans démarrage ni modification d’un autre service.

Aucun reboot global ni redémarrage de Docker n’a été effectué. Le reboot attend
une coordination séparée, avec vérification des autres applications, de l’accès
console, des données persistantes et du garde réseau avant admission des runtimes.
