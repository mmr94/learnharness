# Hébergement privé sur Mimtech

L’entrée est **https://learning.mimtech.fr**. Chaque compte utilise ensuite sa
propre origine, son processus LearnHarness, son profil et ses connexions IA.
Le compte initial `mmr`, identifiant interne `owner`, utilise
**https://owner.learning.mimtech.fr**.

## Architecture et séparation des comptes

```text
Navigateur → HTTPS Nginx → passerelle de comptes 127.0.0.1:4110
                              ├─ owner.learning.mimtech.fr → runtime owner :4109
                              └─ <id>.learning.mimtech.fr  → runtime dédié :4200…4299
```

La passerelle Node valide les sessions et choisit le runtime à partir du registre
serveur. Elle ne monte aucun profil pédagogique, aucune clé IA et aucun socket
Docker. Les origines distinctes empêchent le JavaScript d’une extension du compte
A de lire le compte B après un changement de connexion. Les cookies de session
sont propres à chaque hôte ; aucun cookie d’authentification n’est partagé avec
le domaine parent. Nginx impose `X-Frame-Options: DENY` et
`Cross-Origin-Opener-Policy: same-origin`. La politique HTML de la passerelle et
les deux configurations Nginx utilisent `Referrer-Policy: strict-origin`.

Une session LearnHarness dure 365 jours. L’usage authentifié sur sa propre
origine renouvelle cette échéance avec une précision d’un jour, pour limiter
les écritures dans le registre. Une session précédente encore valide est
migrée à sa prochaine utilisation avant son échéance. La déconnexion, le
changement de mot de passe et la désactivation révoquent les accès concernés.
L’origine personnelle peut rester connectée grâce à son activité même si le
cookie du portail, propre à son hôte, a expiré. Une visite du portail avec un
cookie encore valide le renouvelle. Après son expiration, le portail demande
les identifiants. Le changement de compte depuis le portail révoque la famille
de sessions identifiée par le cookie du portail lorsqu’il est encore présent.

| Élément | Emplacement serveur |
| --- | --- |
| Connexion SSH | `ssh -p 31292 mmr@163.172.111.35` |
| Racine | `/var/www/learnharness` |
| Sources de chaque version | `releases/<version>/` |
| Registre de comptes et empreintes de mots de passe | `accounts/users.json` |
| Sessions de la passerelle | `gateway-state/sessions.json` |
| Profil du propriétaire, conservé sans déplacement | `profile/` |
| Profils supplémentaires | `profiles/<id>/` |
| Paramètres des runtimes | `deploy/users/<id>.env` |
| Version active | `current-release.txt` |
| Admission réseau persistante | `private/network-subnets.txt` |

Les dossiers privés sont en mode `0700`, les fichiers de comptes et sessions en
`0600`. Les mots de passe sont hachés avec scrypt. L’ajout de comptes est une
opération d’administration du serveur ; l’interface publique ne fournit pas
l’administration de Docker ni la création libre de comptes.

Chaque runtime fonctionne comme utilisateur `node` non privilégié (UID 1000),
avec son propre profil en lecture/écriture et son seul répertoire d’autorité
de compte en lecture seule sur `/account-status`. Ce dernier contient une lease
éphémère émise par la passerelle ; le parent des sessions et les autorités des
autres comptes ne sont pas montés. Les mêmes UID dans les conteneurs ne
signifient pas que leurs volumes sont partagés. Le système applicatif est en
lecture seule ; les capacités Linux sont retirées. Un répertoire temporaire de
512 Mio permet aux exercices natifs de lancer des programmes temporaires. La
limite par runtime est de deux cœurs, 3 Gio et 256 processus. Les logs tournent sur
trois fichiers de 10 Mio.

La passerelle seule utilise le réseau hôte et écoute sur `127.0.0.1:4110`.
Son unité `learnharness-gateway.service` gère sa reprise avec une politique Docker
`restart: no`, comme les unités de runtimes. Son admission vérifie le conteneur
exact, ses étiquettes, son image et ses deux montages connus.
Les runtimes pédagogiques utilisent chacun un bridge Docker distinct, avec
communication interconteneurs désactivée, IPv6 désactivée et publication de port
sur `127.0.0.1` uniquement. Le pool réservé est `172.30.240.0/22`, découpé en
réseaux `/29` : port 4109 → indice 0 ; ports 4200…4299 → indices 1…100.
Les collisions avec les routes existantes et les réseaux Docker sont refusées.

## Protection réseau et redémarrages

`deploy/network-guard.sh` installe seulement les chaînes LearnHarness et des sauts
limités à ses sous-réseaux dans `DOCKER-USER` et `INPUT`. Il ne vide aucune règle
ou chaîne d’un autre projet. Les mises à jour de ses propres chaînes se font par
une transaction `iptables-restore --noflush`. Un marqueur d’appartenance empêche
d’écraser une chaîne préexistante inconnue ; l’admission des sous-réseaux est
conservée par remplacement atomique d’un registre privé.

Les connexions établies passent d’abord. Les nouvelles connexions vers l’hôte,
les autres runtimes, les réseaux privés, les adresses de métadonnées, les réseaux
locaux et les adresses publiques de ce serveur sont refusées. Seuls HTTPS public
(port 443) et DNS vers les résolveurs publics configurés sont autorisés.

Cette restriction du déploiement est plus étroite que les possibilités natives
de LearnHarness : un endpoint privé, Ollama extérieur sur `11434`, un service du Mac
ou HTTP public ne sont pas accessibles depuis les runtimes serveur. Le loopback
interne du conteneur reste disponible, notamment pour son callback OAuth ; il ne
donne pas accès au loopback de l’hôte ou du Mac. Une future exception
devra être explicitement limitée à un compte, une destination et un port après
revue. Aucun serveur Ollama ni SDK ESP-IDF/PlatformIO/Wokwi n’est installé ici.

Les runtimes ont une politique Docker `restart: no`. Leur unité
`learnharness-runtime@<id>.service` applique le garde avant `docker start -a`,
vérifie le nom, l’étiquette d’appartenance et la politique de redémarrage du
conteneur, puis surveille ce conteneur uniquement. Elle attend Docker et le garde
LearnHarness. Une défaillance du garde bloque les runtimes LearnHarness, sans
bloquer les autres projets Docker. Aucune modification du démarrage global de
Docker n’est requise.

Le service `learnharness-network-guard.service` restaure les règles après Docker.
Les unités sont vérifiées avec `systemd-analyze verify`. Aucun redémarrage global
de Docker ni redémarrage du serveur n’a été effectué pour tester cette installation.
Le scénario complet après reboot reste donc à vérifier séparément.

La migration de la passerelle vers son unité dédiée a été vérifiée sans changer
d’image ni redémarrer le runtime propriétaire : PID et date de démarrage du
propriétaire inchangés, session HTTPS existante et cours conservés, écoute de la
passerelle confirmée uniquement sur `127.0.0.1:4110`. Voir
[GATEWAY_SERVICE.md](GATEWAY_SERVICE.md).

Ces protections ne transforment pas LearnHarness en service public pour du code
hostile. Les extensions et programmes restent du code de confiance dans le
runtime du compte, avec accès à ses données et à HTTPS public.

## HTTPS et accès aux comptes

Le domaine central et chaque origine utilisateur reçoivent un certificat
Let’s Encrypt individuel par validation HTTP-01. Le wildcard DNS ne nécessite
aucune copie de secret DNS pour ce mécanisme. Le certificat du domaine central
et celui de `owner.learning.mimtech.fr` expirent le **27 février 2027** ;
`certbot.timer` assure le renouvellement. Le hook de déploiement recharge Nginx
uniquement pour les domaines LearnHarness concernés.

Nginx ne route en HTTPS que les vhosts enregistrés. Il réécrit `Host`,
`X-Forwarded-Host`, `X-Forwarded-Proto`, `X-Real-IP` et `X-Forwarded-For` depuis les
valeurs de confiance, retire les en-têtes d’identité entrants et ne transmet pas
les anciens identifiants HTTP Basic. Le garde de compte appartient à la passerelle.

Seuls le manifeste, les trois icônes d’installation et le worker exact
`/learning-sw.js` sont publics. Le worker est servi sans cache, avec une portée
`/`, sans exposer les autres chemins JavaScript. Les API et
profils pédagogiques exigent une session correspondant à l’origine du compte.
Les flux SSE ne sont pas bufferisés ; le proxy n’a aucun cache de contenu privé.
La limite de requête Nginx est de 32 Mio, puis les bornes natives s’appliquent.

Les informations de connexion initiales sont conservées localement, hors Git et
hors des sources envoyées au serveur :

```text
.env.deployment-access
```

C’est un fichier JSON UTF-8 en mode `0600`, contenant `url`, `username` et
`password`. Ne pas l’ajouter à Git, le coller dans un ticket ou mettre ses valeurs
dans une URL. Il sert à la connexion du propriétaire et au helper SSH local.
Il n’est jamais transmis à un autre utilisateur.

## Connexions IA et données

Aucune clé API n’est injectée dans les images ni dans Compose. Chaque compte doit
configurer ses propres modèles et ses propres connexions. Les fichiers
`auth.json` et `*-credentials.json` restent dans son profil, hors de la passerelle.
Aucun token de Codex, Claude ou d’une autre application n’est importé.

Le rappel ChatGPT écoute sur le loopback du conteneur concerné. Le helper
[REMOTE_AUTH.md](REMOTE_AUTH.md) utilise une session du compte et un relais SSH
administrateur vers ce seul conteneur. Il ne copie ni ne lit de token fournisseur.
La connexion ChatGPT personnelle a réussi ; l’éligibilité complète du forfait et
une vraie réponse du tuteur restent des contrôles distincts des tests hors ligne.

Le profil du Mac est distinct de celui du serveur. Le Mac et le téléphone qui
ouvrent l’origine du même compte utilisent ses mêmes données serveur ; aucune
synchronisation du profil de développement local n’est réalisée.

## Construire et publier

Le Dockerfile construit sous Linux x86_64 avec Node **26.13.1**, indépendamment du
Mac Apple Silicon. Les dépendances natives ne sont pas copiées depuis le Mac.
Le runtime contient Chromium pour les démonstrations. Les commandes officielles
sont conservées :

```sh
npm ci
npm run plugins:setup
npm run build
node scripts/smoke-provider-runtime.mjs
node scripts/build-server.mjs
```

Les données, comptes, clés, temporaires de clés, fichiers `.env`, dépendances du
Mac et sorties générées sont exclus du contexte. Les distributions d’exemple
suivies dans `examples/plugins/` restent présentes pour le guide d’extensions.
Le packaging refuse un bundle qui contient des données ou clés de développement.
Ne pas lancer en parallèle les tests qui écrivent le profil de test.

La livraison validée utilise un export strict d’un commit complet, avec
`deploy/export-source.py`, puis vérifie le SHA256 après transfert avant toute
extraction. Le checkout du Mac et ses fichiers privés ne servent pas de source.
Voir [SOURCE_EXPORT.md](SOURCE_EXPORT.md) pour la commande et les contrôles.
`publish.sh` conserve son ancien fonctionnement ; il n’est pas le chemin utilisé
pour cette livraison immuable.

Les deux images sont construites depuis l’export vérifié. La passerelle utilise
un contexte minimal : `gateway/`, licence, manifeste, icônes et worker public.
Le serveur n’a pas Buildx ; le builder Docker classique est utilisé, limité à
deux cœurs et 6 Gio de mémoire sans swap supplémentaire. Les images de version
actives, stables et de retour arrière sont conservées.
Le nettoyage ciblé d’intermédiaires reproductibles est décrit dans
[BUILD_WORKFLOW.md](BUILD_WORKFLOW.md).

L’activation et les retours arrière utilisent un verrou serveur. Une image doit
être construite avant remplacement. Les runtimes activés sont ceux des comptes
autorisés du registre ; les profils sont conservés. Le script attend leur état
sain et celui de la passerelle, puis remplace atomiquement le marqueur de version.
Une version précédente peut être réactivée en cas d’échec. Cela ne restaure pas
les données éventuellement écrites : sauvegarder les profils avant une évolution
de format. Pour la bascule propriétaire vérifiée, utiliser la transaction
[PHASE2_RELEASE.md](PHASE2_RELEASE.md) : point privé cohérent, remplacement ciblé,
vérifications pendant `await-verdict`, puis verdict explicite. Un échec restaure
le profil et les anciennes opérations avant tout redémarrage de l’ancienne image.

Les configurations `deploy/` et les unités systemd sont installées explicitement
sur le serveur. Une modification de ces fichiers exige une nouvelle vérification
de Compose, des unités et de `nginx -t`. La publication des sources ne remplace pas
silencieusement cette configuration de production.

## Administration et maintenance

L’administrateur fournit les comptes par le CLI de la passerelle. Les mots de
passe sont saisis de manière masquée ou par entrée standard, jamais en argument.
Le provisioning appelle explicitement :

```sh
sh deploy/launch-user.sh identifiant port /var/www/learnharness/profiles/identifiant
sh deploy/stop-user.sh identifiant
```

Le premier prépare le certificat et le runtime ; l’enregistrement du compte ne
doit devenir actif qu’après l’état sain du runtime. Le second désactive et arrête
son unité uniquement. Ne jamais sélectionner un profil ou un port depuis une
requête du navigateur.

Commandes d’inspection sur le serveur :

```sh
systemctl status learnharness-runtime@owner.service
journalctl -u learnharness-runtime@owner.service --no-pager -n 50
docker logs --tail 80 learnharness-user-owner
LH_RELEASE="$(cat current-release.txt)" docker compose -f deploy/gateway-compose.yaml ps
```

Les logs peuvent contenir des éléments de leçon ou des diagnostics fournisseur.
Les vérifier avant tout partage. Pour sauvegarder un profil de façon cohérente,
arrêter son unité seulement, créer une archive privée de ce profil puis redémarrer
l’unité. Les sauvegardes contiennent des identifiants d’abonnement et restent privées.
Le dispositif global existant du serveur est retenu, sans chiffrement
supplémentaire propre à LearnHarness. L’adaptation `764fccfa` est installée et
vérifiée : wrapper original des exports appelé une fois avant LearnHarness, deux
exclusions du live remplacé par le snapshot cohérent et correction du seul calcul
d’espace. La configuration courante et les autres étapes restent conservées.
Une préparation globale réelle, la réception distante complète et la restauration
isolée sont vérifiées. Le dry-run installé ne pause aucun service et ne crée aucun
fichier. Le point vérifié précède la connexion ChatGPT ; aucun nouveau passage
planifié ni sauvegarde post-connexion n’est encore prouvé. Voir
[GLOBAL_BACKUP.md](GLOBAL_BACKUP.md).
Aucun timer dédié, clé GPG ou client
Mac n’a été activé. Voir [BACKUP_RESTORE.md](BACKUP_RESTORE.md).
Ne pas nettoyer globalement Docker, ni utiliser de suppression de volumes.

```sh
sh deploy/rollback.sh version-precedente
```

Conserver les images et sources précédentes jusqu’à validation. Vérifier la
compatibilité du format de données avant tout retour à une version plus ancienne.

## État de validation

La préparation a confirmé SSH, DNS, TLS central et propriétaire, configurations
Nginx/systemd, permissions privées et isolation réseau réelle : DNS public et
HTTPS autorisés, hôte, autre runtime joignable depuis l’hôte, métadonnées et LAN
refusés. IPv6 est désactivée dans le namespace testé. Aucun autre service n’a été
arrêté.

La livraison du 29 novembre `20261129-study-push-final` est issue du commit
`2adb8138f83e6d9444c31b2c25f716911077c681` : application Linux
`55037b9eae13`. La passerelle initiale était `6da1909518cf` ; le correctif
`20261129-origin-hotfix` sert désormais l’image `17a050580426`, issue de
`4edda33e`. Cette bascule ciblée a conservé le conteneur, PID, démarrage et image
du runtime propriétaire. La connexion Chrome de production et le handoff du
portail central à l’origine personnelle passent avec `strict-origin`, sans
autoriser les origines nulles ni relâcher les contrôles CSRF. La construction
Next/TypeScript,
l’empaquetage standalone et le contrôle de 595 modules fournisseurs sans tentative
réseau ont réussi. Le runtime vérifie réellement Chromium headless, Skia Canvas,
Resvg et la présence du relais OAuth. Les fichiers privés et le code de construction
de la passerelle sont absents du runtime pédagogique.

Les contrôles HTTPS publics ont confirmé la redirection des pages anonymes vers
la connexion, les API anonymes en `401`, les API authentifiées en `200`, les quatre
ressources d’installation et le worker publics exacts, ainsi que la protection
des autres chemins. Les pages compilées `/study` et `/review` répondent en `200`
avec une session. Une commande
d’abonnement invalide avec l’origine HTTPS correcte atteint sa validation (`400`) ;
la même commande avec une origine étrangère est refusée (`403`). Aucun modèle
n’est invoqué par ces contrôles. La gate HTTP Basic temporaire a été retirée après
validation ; seules les sessions de la passerelle donnent accès aux données.

Lors de la première livraison multiutilisateur, deux comptes synthétiques réels
ont été provisionnés et vérifiés. Chacun ne voyait que son cours ; les cours de l’autre et du propriétaire
répondaient `404`. Un cookie de A présenté sur l’origine B recevait `401`, une
origine A présentée sur B `403`, sans autorisation CORS. Le portail central, le
handoff POST à usage unique et la révocation de la famille précédente après un
changement de compte ont été vérifiés derrière Nginx. Les fixtures ont ensuite
été supprimées par l’API native, les comptes désactivés, leurs sessions révoquées,
leurs unités/conteneurs/réseaux/vhosts/certificats retirés. Leurs profils vides
privés sont conservés en mode `0700` sous `profiles/validation-a/` et
`profiles/validation-b/` ; ils ne sont plus admis au réseau ni démarrés.

Le redémarrage des seuls runtime propriétaire et passerelle a conservé la session
d’accès, le cours vide `chat_mx1ys674_f766bd5c` et son titre complet, ainsi que
Flashcards, Drawing Pad et Rich Code Blocks activés, avec `technicalDiagrams`.
Coding Questions reste désactivé. Les services du propriétaire et le garde sont
actifs ; les autres services du serveur n’ont pas été redémarrés.

La transaction phase 2 a été conclue après vérifications authentifiées et
redémarrages ciblés. Son point privé reste dans `private/upgrade-points/` ; aucune
purge automatique ne l’efface. Les profils désactivés sont restés inchangés.
La préférence `automaticGeneration` du seul propriétaire est activée (révision 2)
selon le choix humain ; elle ne configure aucun modèle ni consentement fournisseur
et ne lance pas de génération à elle seule. Les rappels sont disponibles mais
désactivés, avec zéro appareil inscrit. Les autres comptes gardent leurs réglages.

La connexion ChatGPT personnelle est confirmée. Une réponse réelle du tuteur,
l’éligibilité complète du forfait, la validation sur téléphone physique par
l’équipe et le redémarrage complet du serveur restent des validations distinctes,
non réalisées. L’utilisateur confirme l’installation de la PWA sur iPhone et
signale une ergonomie insuffisante ; voir [MOBILE_VALIDATION.md](MOBILE_VALIDATION.md)
pour son retour.
Le raccordement de sauvegarde n’a pas redémarré le runtime propriétaire ; son
premier passage planifié et un nouveau point post-connexion restent à observer.

### Déploiement du 30 novembre 2026

La livraison active `20261130-sessions-flashcards` (source
`be6eb829e2ed8c1c8ac879685707340b5d62b894`) est confirmée `COMMITTED`.
L’application `0e17c64d0c11` et la passerelle `5acaffbea308` sont saines.
Les contrôles HTTPS exécutés par root et par l’agent ont réussi. La session
existante de 12 heures a survécu à la bascule et son cookie a été renouvelé à
365 jours. Une nouvelle connexion a également obtenu un cookie de 365 jours.
Ces cookies sont propres à leur hôte et portent `Secure`, `HttpOnly` et
`SameSite=Lax`. La connexion ChatGPT et le forfait actif ont été confirmés sans
appel au modèle. Les verrous de livraison ont été libérés. Le nouveau point
privé et les éléments du retour arrière sont conservés.

Références : [authentification Nginx](https://nginx.org/en/docs/http/ngx_http_auth_basic_module.html),
[image officielle Node](https://hub.docker.com/_/node), [développement LearnHarness](development.md).
