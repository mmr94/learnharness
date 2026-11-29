# Audit de sécurité du fork et du portail

État observé le 29 novembre 2026, LearnHarness 0.7.0, base upstream `2112f61f`.
Revue du code et des configurations en cours de préparation. Ce document ne
remplace pas la validation HTTP de la configuration effectivement déployée.

Les premières sections conservent l’analyse de la base personnelle initiale.
La section « Revue du portail multiutilisateur » décrit la frontière d’accès
retenue ensuite et remplace le projet initial HTTP Basic/réseau host.

## Dépendances : résultat initial et correctif compatible

L’audit initial du verrouillage upstream signale **16 paquets vulnérables** :
2 critiques, 4 élevés et 10 modérés. Ce nombre compte les paquets affectés, y
compris les dépendances qui héritent d’une alerte ; il ne représente pas 16
failles indépendantes exploitables dans LearnHarness.

`npm audit --omit=dev --json` réduit ce périmètre à **5 paquets du runtime** :
3 alertes élevées (`puppeteer-core`, `chromium-bidi`, sa copie de `zod`) et
2 modérées (`hono`, `@hono/node-server`). Le `zod` directement installé à la
racine est déjà en 4.6.7 ; l’alerte porte sur la copie 3.25.76 de Chromium Bidi.
Ne pas forcer globalement Zod 4 à la place d’une dépendance Zod 3.

| Chaîne | Versions initiales | Analyse et correction candidate |
| --- | --- | --- |
| `concurrently → shell-quote` | 10.0.5 → 1.9.0 | Injection de commande signalée dans `quote()`. Ici, outils de développement et commandes desktop fixes ; aucune exposition directe établie via les routes web. La candidate résout vers 10.0.7 → 1.12.0. [Avis primaire](https://github.com/advisories/GHSA-pqg4-j6r4-53mv). |
| `puppeteer-core → chromium-bidi → zod` | 25.8.0 → 17.0.2 → 3.25.76 | Chaîne réellement utilisée par le navigateur auxiliaire. L’avis Zod décrit une consommation mémoire excessive sur des collections contraintes surdimensionnées. La candidate met Puppeteer en 25.19.0 et sa chaîne compatible à jour. Il faut tester le navigateur réel après mise à jour. [Avis primaire Zod](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5). |
| Hono / serveur Node Hono | 4.13.13 / 2.1.5 | Dépendances du SDK MCP ; ce ne sont pas le serveur HTTP principal Next.js. Les chemins de code dépendent des fonctionnalités utilisées. La candidate résout vers 4.13.23 / 2.1.11. [Avis primaire sur le traitement des chemins](https://github.com/advisories/GHSA-jpvv-r467-5p4w). |
| ESLint / TypeScript ESLint / glob | Copies anciennes de `brace-expansion` et `minimatch` | Outils de développement. Résolution compatible candidate vers les correctifs disponibles, sans réécriture des règles de lint. |
| Construction desktop Electron | `electron-builder` 26.16.1 et dépendances | Six alertes modérées restent après résolution compatible ; elles appartiennent au groupe de développement/construction desktop, pas au runtime web. La suggestion automatique implique un changement majeur ou un retour de version de l’outil ; ne pas appliquer `--force`. |

Contrôle complémentaire des projets de plugins : **Rich Code Blocks ne présente
aucune alerte**, audits Mac et Linux concordants. Le bandeau de trois alertes
élevées observé pendant `plugins:setup` concerne le projet suivant, **UI Showcase**,
via son outil de test `puppeteer-core@25.8.0 → chromium-bidi@17.0.2 → zod@3.25.76`.
Cette chaîne est entièrement marquée développement ; `npm audit --omit=dev`
renvoie zéro pour ce projet. UI Showcase reste un exemple non activé et cette
dépendance de test n’est pas embarquée dans les paquets core. Son verrouillage
reste à mettre à jour séparément avec les tests navigateur de cet exemple ;
le correctif compatible proposé est Puppeteer 25.19.0, sans forcer Zod 4.

Le correctif a d’abord été calculé **dans un dossier jetable** avec une copie
de `package.json` et de `package-lock.json` :

```sh
npm audit fix --package-lock-only --ignore-scripts
```

Cette opération de contrôle n’a changé ni les fichiers du projet ni ses
`node_modules`. Elle modifie 28 entrées du verrouillage et conserve exactement
les contraintes directes de `package.json`. Son audit résiduel donne
**0 critique, 0 élevé, 6 modérés**, tous dans la chaîne de construction desktop.
La mise en place réelle du verrouillage et ses résultats de validation sont à
reporter dans `LOCAL_SETUP.md` ; le résultat d’une copie de contrôle ne prouve
pas que l’image déployée contient déjà les correctifs.

Après application : `npm ci`, préparation des plugins, tests, typecheck, lint,
build, puis vérification des adaptateurs et du navigateur auxiliaire. Le saut
de version de la dépendance transitive Chromium Bidi est notable, même si la
contrainte directe de Puppeteer reste satisfaite. Reconstruire l’image à partir
du nouveau verrouillage ; changer seulement un fichier local ne corrige pas
une image existante.

## Frontière d’accès web et configuration de déploiement

- Le mode web natif ne possède pas de connexion utilisateur. Les contrôles
  Host et Origin protègent contre certaines attaques intersites et le DNS
  rebinding ; ils ne constituent pas une authentification. Un client non
  navigateur sans Origin peut effectuer des écritures s’il atteint le serveur.
- Le vhost prévu pour `learning.mimtech.fr` impose HTTPS et HTTP Basic sur les
  pages et les API. Seuls le manifeste et les trois icônes PWA bénéficient
  d’exceptions exactes. Ni sous-arbre `/api`, ni sous-domaine wildcard, ni
  chargement d’extension ne doit contourner cette authentification.
- La configuration relaye un Host fixe autorisé, annonce le protocole HTTPS,
  désactive le cache et le buffering des flux, et retire l’en-tête Basic
  `Authorization` avant l’application. Ce mot de passe d’accès n’est pas une
  clé de fournisseur IA.
- Next doit écouter uniquement sur `127.0.0.1:4109`. Tester l’absence de
  listener public avec la configuration finale ; la présence d’un reverse
  proxy ne rend pas sûr un backend directement accessible sur Internet.
- Le runtime prévu est non-root, avec racine en lecture seule, capacités
  supprimées, ressources limitées et un seul volume de profil. Les fichiers
  privés Nginx et le socket Docker ne sont pas montés dans l’application.
- Le réseau host facilite le callback OAuth loopback via un tunnel SSH
  temporaire. **Il permet aussi au backend, aux extensions et aux exercices
  exécutés d’atteindre les autres services loopback de l’hôte.** L’isolation du
  système de fichiers du conteneur ne constitue pas une isolation réseau.
  Ce compromis convient à un runtime personnel de confiance ; un futur atelier
  accueillant du code hostile doit utiliser un exécuteur séparé avec une
  politique réseau propre.

## Secrets, données et fournisseurs

- Le profil et les identifiants de déploiement restent exclus de Git et du
  contexte Docker. Les fichiers d’abonnement appartiennent à LearnHarness ;
  aucun jeton d’une autre application ne doit être copié.
- Les secrets du profil sont des fichiers locaux protégés par permissions,
  pas un coffre chiffré. Les sauvegardes du profil doivent donc être traitées
  comme privées. Arrêter l’unique writer avant une copie cohérente.
- Les outils natifs de lecture appliquent les interdictions de chemins
  sensibles et la restriction facultative des dossiers autorisés. Cette
  restriction existe dans le code actuel, même si certains passages de la
  documentation upstream sont plus anciens. Elle n’isole pas les extensions
  Node ni les programmes exécutés par Coding Questions.
- Coding Questions démarre la recette de test avec `shell: false`, des limites
  de temps et de sortie, puis tente de nettoyer son groupe de processus.
  La recette peut néanmoins explicitement lancer un shell ou un autre
  exécutable et accède aux droits du runtime. Ce n’est pas un bac à sable de
  code non fiable.
- Les abonnements refusent une connexion absente ou indisponible sans repli
  automatique vers une clé API. L’authentification, l’éligibilité réelle du
  compte et les quotas ne sont pas prouvés par les tests synthétiques.

### Trace d’instrumentation et données locales

Le premier build a montré une entrée `data/chats/*.tmp-*` dans
`.next/server/instrumentation.js.nft.json`. La copie standalone a échoué quand
ce fichier temporaire a disparu pendant l’exécution simultanée des tests.
L’exclusion de `data/` dans les traces des routes ne suffit donc pas à établir
que le bundle est privé.

Le code installé de Next 16.4.6 applique le post-filtre
`outputFileTracingIncludes`/`outputFileTracingExcludes` aux traces des routes
dans `collect-build-traces.js`, puis copie séparément la trace d’instrumentation
dans `build/utils.js`. Le build signalait deux accès dynamiques entraînant le
balayage de tout le projet : le lancement du binaire Electron auxiliaire et le
calcul de la destination d’un PDF téléchargé.

Un correctif limité ajoute l’annotation `turbopackIgnore` aux arguments de ces
deux opérations dans `src/agent/subagents/headless.ts` et
`src/agent/tools/pdf-read.ts`. Le lancement du programme, la destination des
fichiers et les contrôles d’accès à l’exécution ne changent pas. Les exclusions
des dépendances et l’initialisation de l’instrumentation restent intactes.

La preuve finale requiert un build frais sans tests concurrents, l’inspection
de **toutes** les traces NFT et du standalone pour les profils, fichiers
`auth.json`, credentials et `.env*`, puis le smoke des fournisseurs natifs.
Le garde-fou de `build-server.mjs` qui refuse un profil embarqué doit rester
actif ; supprimer des données du bundle après fuite n’est pas une preuve que
le traçage est correctement limité.

Le fichier local d’accès au déploiement doit utiliser un nom protégé, par
exemple `.env.deployment-access`, et ne pas être un texte ordinaire sous les
documents de l’apprenant. Un contrôle pur de `isSensitivePath` confirme que ce
nom, y compris dans un sous-dossier et avec une casse différente, est refusé
sans lire son contenu. Cette protection concerne les outils natifs de lecture,
pas les programmes exécutés ni une extension Node de confiance.

## Revue des changements multilingues

Le changement de langue est une préférence non secrète limitée à `en`/`fr`.
L’interface utilise du texte React et des attributs, sans interpréter la
traduction comme HTML ni demander une traduction à un service externe.
L’état du fournisseur de langue est propre à l’arbre React, sans variable
globale partagée entre requêtes serveur.

La revue a relevé un cas de robustesse du dictionnaire : les clés héritées
`constructor`, `__proto__`, `toString` et les paramètres d’interpolation ne
doivent pas être lus depuis le prototype. L’agent d’intégration a ajouté
`Object.hasOwn` et des régressions dédiées. Ce point ne démontre pas une fuite
de données ; il évite des résultats non textuels et des erreurs de rendu.

## Vérifications effectivement exécutées pendant cette revue

| Vérification | Résultat |
| --- | --- |
| Lecture de l’audit initial et audit production sans dépendances de développement | 16 alertes au total ; 5 dans le runtime initial |
| Résolution compatible dans une copie jetable, sans `--force` ni scripts d’installation | 28 entrées du verrouillage actualisées ; 6 alertes modérées desktop restantes |
| Comparaison du manifeste racine avant/après dans la candidate | Contraintes directes et métadonnées identiques |
| `NODE_ENV=test tsx --test tests/browser-api-access.test.ts` | 11 tests réussis, aucun échec |
| Revue statique des fichiers Docker, Nginx, règles d’accès et isolation du profil | Conclusions et limites ci-dessus ; configuration encore en préparation au moment de la revue |

Les tests de cette revue utilisent des requêtes synthétiques ; ils n’ouvrent
aucun compte fournisseur et ne consomment aucune inférence payante. Les tests
HTTPS/401, le contrôle des listeners, les permissions du profil et la reprise
après redémarrage doivent être vérifiés par la livraison finale. Aucun test
d’intrusion du serveur ni exploitation des avis de dépendances n’a été réalisé.

## Validation finale de la base corrigée

Le responsable d’intégration a appliqué le verrouillage compatible, réinstallé
les dépendances et reconstruit la base. Les résultats ci-dessous sont ses
preuves d’intégration, distinctes des tests exécutés directement par cette revue :

- Audit production : **0 vulnérabilité**. Audit complet : **6 alertes modérées**,
  limitées à la chaîne de construction desktop de développement décrite plus haut.
- Build macOS réussi ; inspection des **57 traces NFT**, instrumentation incluse,
  et du standalone : **aucun chemin privé** ; paquet serveur construit, 191 Mo.
- Smoke des fournisseurs natifs : **595 modules**, aucune connexion réseau.
  Smoke des abonnements officiels réussi en démarrage production et développement,
  avec fournisseur simulé et réseau externe bloqué.
- Build Linux de l’image de base, création du paquet serveur et même smoke
  sans réseau réussis. Vérification réelle du navigateur Chromium Linux réussie
  hors ligne, après mise à jour de Puppeteer.
- Régressions ciblées : 42 tests concernés par l’image externe et 17 tests
  des garde-fous de traçage et de paquet desktop réussis. Une attente exacte
  devenue obsolète après le renforcement des exclusions a été actualisée.
- Suite globale après gel du portail : **5 688 tests**, **5 686 réussis**, deux
  ignorés, aucun échec ni annulation. Typecheck global réussi et lint sans erreur
  (un avertissement upstream dans une fixture `<head>`).

## Revue du portail multiutilisateur

Cette section décrit l’architecture multiutilisateur qui **remplace** la
configuration personnelle initiale HTTP Basic/réseau host évoquée plus haut.
La passerelle et les scripts étaient encore en préparation côté serveur au
moment de cette revue ; les preuves HTTP locales ne prouvent pas un déploiement.

### Autorité et séparation des profils

Le portail central authentifie par mot de passe scrypt et n’expose aucune API de
profil. Chaque compte possède une origine `<id>.learning.mimtech.fr`, un runtime,
un volume de profil et un réseau bridge distincts. Le routage de la passerelle
est choisi exclusivement par le compte de la session et un port loopback validé
du registre privé ; les identifiants, URL et en-têtes fournis par le client ne
sélectionnent pas un runtime. Le socket Docker et les profils ne sont pas montés
dans la passerelle. Les scripts de provisionnement administratifs ne sont pas
des routes web.

Les cookies de session `__Host-` sont Secure, HttpOnly, SameSite=Lax, Path=/,
sans Domain. Ils sont liés à l’origine exacte et ne sont pas transmis au runtime.
Les origines distinctes sont nécessaires : avec une origine partagée, un onglet
ou une extension frontend du compte A pourrait continuer à effectuer des
requêtes au compte B après changement de cookie. Une purge de cache seule ne
résoudrait pas ce problème.

Le transfert central vers le compte utilise un ticket aléatoire à usage unique,
stocké uniquement sous forme de hash, valable 60 secondes et lié à l’autorité
du compte. Le ticket voyage dans le corps d’un formulaire POST, jamais dans une
URL. La destination exige l’Origin central exact et le bon identifiant d’hôte ;
la suppression durable du ticket précède la création de la session. Une simple
navigation GET vers un callback ne connecte donc pas un visiteur au compte d’un
tiers. Les redirections restent des chemins internes validés.

Les écritures privées exigent l’Origin exact. Les lectures avec un Origin
étranger sont refusées, les en-têtes CORS du runtime sont retirés et les réponses
portent COOP/CORP same-origin, X-Frame-Options DENY et Referrer-Policy no-referrer.
Les scripts de service worker sont refusés. La configuration Nginx doit écraser
X-Real-IP ; l’en-tête n’est accepté comme adresse de limitation que depuis un
pair loopback et après validation de sa syntaxe IP.

### Refus par défaut et révocation

Les registres de comptes, sessions et tickets sont des fichiers réguliers
privés, lus sans suivre de lien symbolique, avec taille et schéma bornés. Les
remplacements sont atomiques et synchronisés sur disque. Un fichier corrompu ou
des permissions trop larges provoquent un refus, sans écraser le registre.
Les changements administratifs et le provisionnement partagent un verrou ; un
doublon refusé ne doit pas arrêter le runtime préexistant.

La dérivation scrypt est limitée globalement à deux vérifications simultanées,
sans file d’attente illimitée ; les tentatives sont limitées par adresse et par
nom de compte indépendamment de l’adresse. Les tables de limitation sont bornées.
Les sessions sont invalidées par expiration, changement de mot de passe,
suspension ou modification de l’autorité du registre. Les flux persistants
sont revérifiés périodiquement et la déconnexion ferme immédiatement les flux
de la session concernée, sans fermer ceux d’un autre compte.

La revue a également relevé une capacité initialement non bornée du proxy :
un utilisateur pouvait garder de nombreux flux SSE ouverts dans la passerelle
commune. Le proxy limite maintenant les requêtes simultanées à **64 par compte**
et **256 au total**, avant d’ouvrir la connexion upstream. Le dépassement est
refusé immédiatement avec 429 par compte ou 503 globalement, sans file d’attente.
La fermeture normale, l’erreur et l’abandon du client libèrent la capacité.
La revérification périodique ne relit une même session qu’une fois par cycle,
sans conserver cette autorisation entre les cycles. Ces bornes limitent la
consommation du proxy ; elles ne constituent pas une garantie générale contre
un déni de service distribué.

La revue avait reproduit un défaut P2 : une connexion centrale A puis B depuis
le même navigateur laissait la session de l’origine A valide. Ce point est
corrigé par une famille de sessions. Un cookie `__Host-lh-portal` limité au
portail désigne un parent racine ; le ticket et la session enfant ne conservent
que son hash. L’enfant exige un parent vivant, de même compte et de même
autorité ; son expiration est bornée par celle du parent. La connexion centrale
suivante révoque la précédente famille de ce navigateur et ses flux, sans
révoquer les autres appareils. Un ticket encore non consommé ne peut pas recréer
un enfant après cette révocation. La déconnexion d’un enfant de portail révoque
également sa famille.

Les connexions directes sur l’origine du compte, utilisées notamment par les
helpers et les PWA, créent volontairement des sessions indépendantes. Une
connexion centrale ne les révoque pas ; leur propre déconnexion, leur expiration
et les changements administratifs restent effectifs. Il ne faut donc pas
présenter le changement de compte central comme une déconnexion de tous les
contextes de connexion d’un appareil physique.

### Vérifications indépendantes du code figé

- Les six suites `tests/multiuser-*` ont été exécutées séparément des builds et
  des tests globaux après correction des familles et du plafond proxy :
  **69 tests réussis**, aucun échec ni test ignoré. Elles couvrent comptes,
  transfert, passerelle, pages, client et provisionnement.
- Une matrice supplémentaire jetable a vérifié les hôtes étrangers, sous-domaines
  trop profonds, ports inattendus, cibles HTTP absolues, Origin étranger ou null,
  identité client forgée, retrait d’Authorization et des en-têtes CORS du runtime.
  Aucun de ces cas n’a atteint le runtime de l’autre compte.
- Une sonde indépendante a suspendu A pendant son flux SSE : A a été fermé et
  refusé ensuite, tandis que le flux B restait actif.
- Après reproduction du défaut initial, deux sondes ont vérifié sa correction :
  A est refusé et son flux fermé après la connexion centrale B, tandis qu’une
  session directe A reste valide ; un ticket A non encore consommé échoue avec
  401 après le changement central.
- Deux sondes supplémentaires ont vérifié la libération du plafond global :
  après erreur de connexion upstream, puis après abandon du client avant les
  en-têtes de réponse. B était refusé sans atteindre son backend pendant la
  saturation, puis admis après libération. Les **6 sondes finales ont réussi**.

Les journaux locaux sont `/tmp/learnharness-security-multiuser-tests.log` et
`/tmp/learnharness-security-independent.log`. Ils utilisent uniquement des
comptes et mots de passe synthétiques, sans fournisseur IA.

L’agent de déploiement rapporte en outre des tests réels dans le conteneur Linux
non-root sur le bridge réservé : DNS public et HTTPS autorisés ; accès au port
public de l’hôte, à un autre runtime, au bridge hôte, aux métadonnées cloud,
au LAN et au HTTP public non autorisé refusés. IPv6 est désactivé dans le réseau
Docker et dans le runtime. Ces résultats doivent être conservés et vérifiés
pour les réseaux effectivement activés avant publication ; le réseau host ne
doit pas être réintroduit dans un runtime utilisateur.
