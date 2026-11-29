# Transaction de mise à jour du propriétaire

Cette procédure est réservée au passage de la production propriétaire vers une
version déjà construite et exportée depuis les fichiers Git suivis. Elle conserve
un point privé du profil et des opérations hôte avant que la nouvelle version
puisse écrire. Elle ne définit aucune sauvegarde périodique, rétention, clé de
chiffrement ou destination externe.

## Préconditions

- Maintenance administrative exclusive, sans provisioning, sauvegarde, reboot,
  redémarrage Docker ni autre activation concurrente. Les contrôles externes se
  font pendant cette même fenêtre.
- Le seul compte activé est `owner`, port 4109. Aucun autre runtime ne fonctionne.
  Les unités propriétaire et passerelle sont déjà actives, saines et activées au
  démarrage ; les trois unités LearnHarness sont installées.
- Les deux images de la version courante et de la candidate existent. Les sources
  candidates sont immuables dans `releases/<version>/`, avec leur propre script
  `deploy/activate.sh` et les fichiers d’opérations approuvés.
- Ne pas installer préalablement les opérations candidates dans le `deploy/`
  actif : la transaction doit capturer les opérations antérieures avant leur
  remplacement.

Une passerelle ayant reçu un correctif indépendant peut conserver son tag lors
d’une livraison de l’application. Ce cas exige l’option explicite décrite
ci-dessous ; sans cette option, les deux images doivent toujours porter le même
tag que la version applicative, comme dans la procédure historique.

Le verrou du registre utilise exactement le contrat `O_EXCL` du CLI de comptes.
Il reste présent du début de la copie à la fin de la validation ou du rollback.
Les CLI ordinaires de modification des comptes échouent pendant cette période.
Les verrous de version puis de déploiement sont relâchés avant chaque activation
enfant, qui les réacquiert elle-même. Cette procédure ne constitue donc pas une
barrière contre un administrateur root qui lancerait directement une autre
activation : l’exclusivité de maintenance est une précondition explicite.

## Exécution

Ouvrir une session SSH avec terminal et conserver son entrée standard ouverte.
Depuis `/var/www/learnharness`, après validation des images et du créneau :

```sh
release=VERSION_CANDIDATE_VALIDEE
sudo -n python3 -I "releases/$release/deploy/release-with-profile-point.py" "$release" --operator-verdict-stdin --verdict-timeout-seconds 600
```

Pour conserver la passerelle corrigée existante pendant une livraison de
l’application seule, ajouter sa version validée :

```sh
sudo -n python3 -I "releases/$release/deploy/release-with-profile-point.py" "$release" --gateway-release 20261129-origin-hotfix --operator-verdict-stdin --verdict-timeout-seconds 600
```

Cette option sélectionne une image déjà présente ; elle ne construit ni ne retague
la passerelle. La version précédente réelle est lue depuis sa référence Docker et
son label, puis enregistrée dans le point privé avec la version candidate et les
identités des images. Le rollback réutilise cette version précédente réelle,
même si la version candidate explicitement choisie est différente. Le profil est
restauré avant le redémarrage des anciens writers. La passerelle peut être recréée
avec la même image pendant la transaction : cette option ne promet pas une
connexion sans interruption.

Le délai de validation est un argument obligatoire, compris entre 1 et
1 800 secondes. La commande s’exécute comme root pour préserver les propriétaires
et modes des copies privées. Le child d’activation s’exécute comme `mmr`, UID1000,
afin que les descripteurs de runtimes restent administrables par cet utilisateur.

La transaction prend les verrous dans l’ordre version, registre de comptes puis
déploiement. Elle arrête uniquement la passerelle et le runtime propriétaire,
copie le profil cohérent et les opérations antérieures, puis installe les fichiers
source candidats en préservant `deploy/users/` et `deploy/user-hosts/`. Les trois
seules unités remplacées sont le template runtime, la passerelle et le garde.
Aucun timer de sauvegarde, unité de sauvegarde ou LaunchAgent n’est installé ou
activé. Les unités de comptes synthétiques désactivées restent désactivées.

Le point est créé dans :

```text
private/upgrade-points/<version-candidate>-<UUID>/
```

Son dossier est en mode `0700` et son manifeste en `0600`. Le manifeste contient
les empreintes SHA256, tailles, modes, UID/GID et dates des fichiers, les images et
la version précédentes ainsi que la phase courante. Les liens symboliques, liens
durs et fichiers spéciaux sont refusés. Ce point local privé contient aussi les
fichiers d’authentification du profil ; il n’est pas une sauvegarde chiffrée et
n’est jamais publié ni purgé automatiquement.

L’activation candidate utilise explicitement `--defer-rollback`. Cette option
empêche l’activation de redémarrer d’elle-même une ancienne image sur un profil
éventuellement modifié. Sans cette option, le comportement standard existant
d’`activate.sh` est conservé.

Chaque child est contenu dans un service systemd transitoire
`learnharness-upgrade-<UUID>.service`, avec l’utilisateur `mmr`,
`KillMode=control-group` et une durée maximale. Aucun fichier d’unité n’est
installé et aucun service transitoire n’est activé au démarrage. Son arrêt et la
fin de son cgroup sont attendus avant toute restauration de profil ; un child
tardif ne doit pas pouvoir reprendre une activation pendant celle-ci.

## Validation et verdict

Les phases sont émises en JSON immédiatement, sans contenu du profil ni sortie
capturée des commandes. Avant `await-verdict`, les contrôles internes vérifient
les images, la santé, les API locales, le rendu SSR de `/study` avec les en-têtes
de compte imposés, les limites HTTPS anonymes et le worker public identique à la
source candidate. Ils ne déclenchent aucune génération IA.

À la phase `await-verdict`, garder la session ouverte. Depuis le Mac, effectuer
les contrôles authentifiés et visuels prévus, notamment :

```sh
node deploy/verify.mjs
```

Ce vérificateur couvre les pages `/study` et `/review`, les API, les ressources
publiques exactes et les protections d’origine. Les identifiants restent dans le
fichier privé local ; ils ne sont pas copiés sur le serveur par la transaction.

Si tous les contrôles sont satisfaisants, saisir exactement une ligne dans le
terminal de transaction :

```text
commit
```

Pour refuser, saisir :

```text
rollback
```

Aucune commande shell ou commande de vérification arbitraire n’est acceptée.
Un verdict invalide, la fermeture de stdin, l’expiration du délai ou une
interruption déclenchent la même procédure de rollback.

## Ordre garanti du rollback

1. Attendre l’arrêt du child transitoire, puis arrêter passerelle et propriétaire.
2. Conserver le profil courant sous `phase2-profile/` dans le point privé.
3. Restaurer la copie du profil et vérifier intégralement ses empreintes et
   métadonnées. Le manifeste passe alors à `profileRestored: true`.
4. Restaurer les anciennes opérations et les trois unités, recharger systemd et
   rétablir le marqueur de version antérieure.
5. Vérifier les identités des anciennes images, puis seulement activer cette
   version avec `--defer-rollback` depuis le script candidat conservé.

Les comptes et l’état de passerelle ne sont jamais restaurés : une révocation ou
une modification de session ne recule pas. Les nouvelles données du profil
candidate sont conservées privées pour examen ; elles ne sont pas fusionnées
automatiquement dans le profil restauré.

Si l’arrêt du cgroup ou une restauration ne peut pas être prouvé, aucun ancien
writer n’est démarré. Le manifeste indique `recovery-required`, les writers
propriétaire sont arrêtés au mieux et le verrou du registre reste présent.
L’administrateur doit alors inspecter le point et les services avant toute reprise.
Ne pas supprimer ce verrou à l’aveugle, ni lancer directement une ancienne image
sur le profil courant. Une coupure machine ou `SIGKILL` nécessite également cette
inspection explicite ; aucune récupération automatique n’est revendiquée.

## Contrôles hors production

```sh
python3 -B -m unittest discover -s deploy/tests -p test_phase2_release.py -v
python3 -B -m unittest discover -s deploy/tests -p test_gateway_service.py -v
sh -n deploy/activate.sh
node --check deploy/verify.mjs
```

Les fixtures exécutent les chemins réels de copie/restauration et les verrous,
avec un contrôleur système simulé. Elles contrôlent le refus du CLI Node pendant
les phases, l’ordre profil/opérations avant ancienne activation, la conservation
des sessions révoquées et du profil candidate, ainsi que l’arrêt du child tardif.
Aucun test de cette suite n’arrête un service réel ni ne lit un profil personnel.
