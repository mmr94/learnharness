# Sauvegarde et reprise — dispositif global retenu

Décision utilisateur du 29 novembre 2026 : utiliser le mécanisme de sauvegarde
déjà présent sur le serveur, sans ajouter de chiffrement propre à LearnHarness.
L’adaptation issue du commit `764fccfa` est **installée et vérifiée**. Une
préparation globale réelle, la réception distante de l’archive et une restauration
isolée ont réussi. La destination, les valeurs courantes de conservation,
l’horaire et les étapes des autres applications restent inchangés. Le premier
passage planifié après installation reste à observer.

Aucune clé GPG de production, sauvegarde périodique dédiée, copie Mac ou
LaunchAgent LearnHarness n’a été activé. Les outils GPG/Mac conservés dans le
dépôt sont un prototype alternatif non retenu, pas un choix utilisateur encore
attendu.

## Intégration installée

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

L’intégration minimale installée utilise un wrapper du hook existant, en
conservant ses étapes et sa politique. Un correctif distinct de dimensionnement mesure la
sélection GNU tar réelle au lieu de sommer les arbres exclus. Il ne change ni
le seuil ni les exclusions des autres données. Les constats opérationnels réels
restent dans un audit privé hors dépôt ; aucun service tiers n’a été modifié.
Voir [GLOBAL_BACKUP.md](GLOBAL_BACKUP.md) pour la couverture conservatrice et la
restauration, et [GLOBAL_BACKUP_AUDIT.md](GLOBAL_BACKUP_AUDIT.md) pour les preuves
du correctif de dimensionnement.

## Cohérence et restauration vérifiées

Une copie de profil doit arrêter ses seuls writers LearnHarness sous les verrous
d’administration, puis reprendre uniquement les services précédemment actifs.
Les workers de notifications sont dans le processus applicatif et suivent cette
pause. Les arrêts ne modifient pas l’état `enabled` des unités. Une génération IA
en cours peut être interrompue ; le mécanisme de copie ne rejoue aucun appel IA.

La copie réelle et sa restauration isolée vérifient 8 104 entrées : 7 231 fichiers
et 873 répertoires, leurs empreintes, permissions et UID/GID. Les profils, comptes,
configurations et points privés sont conservés. Les autorités des trois comptes
sont renouvelées : sessions, handoffs et leases sont vidés, et `sessionVersion`
incrémenté pour invalider les anciens bindings Push. Cette rotation ne modifie
pas les tokens IA des profils. Un conteneur jetable de l’image applicative issue
de `2adb8138`, sans réseau et avec le seul profil restauré, valide le cours et les
trois plugins. Aucun dossier restauré n’est activé en production.

Les 23 tests du nouveau hook et de son wrapper, ainsi que les 18 tests GNU tar du dimensionnement, passent
en isolation. Ils couvrent notamment les profils orphelins, points privés de
reprise, fichiers pédagogiques aux suffixes habituellement exclus, interruptions,
ajouts tardifs refusés, modes et propriétaires restaurés. La preuve réelle est
distincte : les deux fichiers LearnHarness extraits de l’archive globale sont
identiques à ceux restaurés, et les 9 668 362 331 octets distants ont été relus
intégralement avec un SHA256 conforme au reçu. L’installation vérifie aussi les
empreintes des opérations et un dry-run sans pause, création de fichier ni stderr.

Le point restauré précède la connexion ChatGPT réussie. Il ne prouve donc pas
la sauvegarde des nouveaux identifiants issus de cette connexion. Une sauvegarde
post-connexion et le premier passage planifié après installation restent à
observer. Aucun reboot global n’a été effectué.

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

L’arbre LearnHarness sur l’hôte occupe environ 300 Mio au point de mesure.
Les images Docker sont comptées séparément. Le nettoyage ciblé de 17 artefacts
intermédiaires de nos constructions a récupéré **19,29 Go mesurés**, en conservant
les images applicative et passerelle actives, les versions stables et le retour
arrière. Aucun volume pédagogique ni archive de sauvegarde n’a été retiré par
ce nettoyage ; aucun prune global n’a été utilisé.

Les mesures de place sont ponctuelles. La prévention de l’accumulation des builds
et les limites de son outillage sont décrites dans [BUILD_WORKFLOW.md](BUILD_WORKFLOW.md).
Elles ne définissent aucune nouvelle rétention des données ou sauvegardes.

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
