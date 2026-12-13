# Audit de sécurité du fork et du portail

Ce document conserve les observations de phase 1, puis la revue des ajouts de phase 2. La phase 2 est déployée et les contrôles indépendants de livraison passent ; la transaction de livraison est confirmée `COMMITTED`. Les preuves synthétiques, les observations HTTP de production et les essais physiques restant à faire sont distingués ci-dessous.

**Réserve mobile — retour utilisateur :** la PWA ajoutée à l’écran d’accueil d’un iPhone est jugée insuffisamment responsive et ergonomique. L’utilisateur n’a pas testé Safari en onglet ni Android ; la portée du problème et sa cause restent à déterminer. Les contrôles à 390/768/1 280 px restent valables pour les scénarios exécutés et ne constituent pas une validation complète de l’ergonomie mobile. La recherche d’outils de QA est en cours ; aucune correction UI ni nouvelle suite n’a été réalisée pour ce retour. Voir [MOBILE_VALIDATION.md](MOBILE_VALIDATION.md).

La suite globale de phase 2, avant le correctif Chrome décrit ci-dessous, compte 5 956 tests : 5 954 réussis, deux ignorés, aucun échec ni annulation. La livraison du correctif sans plan a été contrôlée sur le serveur : une vraie leçon vide retourne ses sources avec `200` et `nodes: []`. Les contrôles d’interaction navigateur décrits ci-dessous restent ceux de la fixture compilée, sans les confondre avec des essais sur téléphone physique.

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
Dans la phase 1, les scripts de service worker sont refusés. La phase 2 conserve ce refus général et ajoute la seule exception de confiance `/learning-sw.js`, servie par la passerelle ; son périmètre est précisé plus bas. La configuration Nginx doit écraser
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


## Phase 2 — fiches, révisions et rappels : revue du code implémenté

**Statut : phase 2 déployée, contrôles indépendants réussis, transaction confirmée `COMMITTED`.** Le code, le paquet et les interactions CRUD/révision sur fixture sont validés ; les observations HTTP de production sont distinctes de ces tests. Les chiffres de la section « Validation finale de la base corrigée » sont son historique, pas le nouveau total ni un audit des nouvelles dépendances. Le bilan global courant et ses limites sont suivis dans [STUDY_VALIDATION.md](STUDY_VALIDATION.md) et [LOCAL_SETUP.md](LOCAL_SETUP.md).

### Sources, confirmation et sortie des modèles

Les checkpoints possèdent des preuves ancrées dans les messages natifs, des occurrences et un digest canonique. Le constructeur exclut les questions non répondues, solutions engagées encore privées, placeholders et générations avortées. Une réponse libre ou un résultat de plugin reste « non évalué » quand son contrat ne définit pas une correction universelle. Ni le graphe, ni une fiche générée, ni une auto-évaluation de carte ne sont des mesures de maîtrise.

Le tuteur peut proposer un checkpoint via un intent explicite et acquitté. Le coordinateur ne confirme pas le checkpoint : **la confirmation humaine est une mutation distincte**. La politique est désormais validée par l’utilisateur : l’IA propose la fin d’étape, l’humain confirme, puis la fiche est générée automatiquement. `turn-settled` et les reprises au redémarrage ne donnent aucune autorisation implicite de clôture.

Les fiches sont versionnées ; source, révision et digest sont revérifiés avant application. Un résultat tardif ne remplace ni une source modifiée, ni une fiche archivée, ni une édition manuelle sans l’autorisation supplémentaire correspondante. Les cartes générées ne peuvent référencer que les preuves admises. Les textes de l’apprenant, titres, codes et formules restent littéraux ; le catalogue d’interface n’est pas appliqué arbitrairement à leur contenu. Voir [STUDY_CONTRACT.md](STUDY_CONTRACT.md).

La génération utilise le modèle Économique du **compte concerné**, sans fournisseur de secours. Le mode automatique reste désactivé par défaut pour les autres comptes. L’option `automaticGeneration=true` est appliquée pour `owner`, puis relue via l’API après écriture avec contrôle de révision. Cette décision n’authentifie aucun modèle et ne remplace pas le consentement natif de la connexion pour les usages d’arrière-plan. La file est bornée à dix travaux en attente et un actif ; les admissions et reçus rendent les demandes répétées idempotentes. Une interruption devient un état visible sans rejouer automatiquement de requête au redémarrage. **Aucune connexion IA ni appel de modèle réel n’a été utilisé pour les tests de phase 2.**

### Révisions et idempotence

L’import de cartes conserve les reçus et délègue à Flashcards l’écriture de ses cartes et échéances. L’adaptateur ne remplace pas FSRS et ne remet pas à zéro les historiques existants. Une fiche ou une version ne devient pas une autorisation de modifier un autre profil.

Les séances de 3 / 5 / 10 minutes comptent le temps actif sous un bail serveur de 15 secondes. Pause, expiration de temps, perte d’onglet et redémarrage ne notent jamais une carte automatiquement. Un résultat de notation incertain reste en attente de réconciliation sous sa même identité ; cette incertitude bloque la progression plutôt que fabriquer un acquittement ou un second enregistrement. Réviser des cartes enregistrées n’appelle pas de modèle ; le serveur reste nécessaire dans la version web actuelle.

### Autorité des comptes et Web Push

Chaque compte conserve son origine et son runtime. L’identité/origine d’un compte ne doit jamais être recyclée pour une autre personne. Les nouvelles API de fiches, révisions et rappels ne permettent pas de choisir un profil ou upstream à partir d’une valeur client. La passerelle contrôle l’identité, l’origine et les flux comme pour les routes pédagogiques existantes.

Le service push exige deux accords distincts : un calendrier explicitement choisi et l’activation du navigateur sur chaque appareil. Aucun horaire implicite n’autorise un envoi. Lors de cet audit, seules les propositions déjà dues déclenchaient un rappel. Le service inclut désormais les nouvelles cartes disponibles dans la limite quotidienne du paquet. L’envoi des rappels ne fait pas appel à un modèle.

La passerelle publie des leases de compte privés, montés en lecture seule dans le runtime, avec **30 secondes de validité maximum**. L’admission relit l’autorité immédiatement avant une tentative réseau ; une autorité absente, périmée, incohérente ou rattachée à un autre compte ferme l’accès. Les changements administratifs cessent le renouvellement ; un lease déjà publié n’est pas présenté comme une révocation rétroactive instantanée. Le contrat est dans [RUNTIME_AUTHORITY.md](RUNTIME_AUTHORITY.md).

Les endpoints et clés de `PushSubscription`, ainsi que la clé VAPID privée, sont conservés à côté de `LH_AUTH_FILE` dans `.env.study-reminders.json` et `.env.study-webpush`, hors Git et logs. Les statuts publics ne les exposent pas. Le transport accepte uniquement les opérateurs push HTTPS reconnus, refuse les réseaux privés et les redirections, et borne taille, délais et tentatives. Une souscription ne doit pas devenir une primitive SSRF vers l’hôte ou un autre runtime.

Le seul script accepté pour l’enregistrement est **`/learning-sw.js`**, lu et servi directement par la passerelle de confiance ; les réponses des runtimes ne peuvent élargir `Service-Worker-Allowed`. Le worker n’intercepte aucune requête `fetch` et ne met en cache aucune conversation, clé, réponse d’API ou donnée push. Le texte et le lien du payload ne font pas autorité : il affiche un message générique et ouvre le chemin fixe `/review` de la même origine. Un login/handoff conserve le worker via une purge de cache seule ; la déconnexion explicite purge cache et stockage. L’ancienne autorité serveur ne survit pas à une simple présence du worker dans un navigateur.

La connexion dans Chrome en HTTPS de production est vérifiée : portail central → handoff → origine personnelle, puis présence de l’espace et du cours, sans publier leurs identifiants ou titres. Le correctif poussé `4edda33e` remplace la politique HTML `no-referrer` qui amenait Chrome à envoyer `Origin: null` par `strict-origin`, dans la passerelle et les deux configurations Nginx. La passerelle alignée est active (image `17a050580426`, révision `4edda33e`) ; les réponses publiques du portail et de l’origine personnelle présentent `strict-origin` aux deux niveaux Nginx/passerelle. Le backend, l’image applicative et le marqueur de livraison phase 2 restent inchangés. Cette correction conserve les contrôles d’origine, elle n’autorise pas les requêtes d’origine nulle.

Une nouvelle fixture Chrome authentifiée valide séparément le contrat de purge : après login direct, `Clear-Site-Data: "cache"` conserve un worker enregistré (un enregistrement, permission `default`) ; après logout, `"cache", "storage"` laisse zéro worker et l’API retourne `401`. L’ancienne limite du harnais `403` est donc levée pour ce scénario synthétique. Le handoff intersite de la fixture `.localhost` reste volontairement refusé ; le handoff réel est validé en HTTPS de production. Ces essais ne créent ni souscription ni notification réelle. Les 45 tests ciblés de la passerelle et les 33 tests multiutilisateur/Study Push reproduits par le responsable passent, avec typecheck/lint sans erreur et un avertissement préexistant.

La durée de vie transport est bornée à **deux heures**. Une tentative réseau à acceptation incertaine n’est pas automatiquement renvoyée ; la reprise d’un état `sending` après panne ne fabrique pas une deuxième livraison. Les retours temporaires explicites peuvent être retentés dans des bornes. L’état dû est relu avant envoi, mais un message déjà expédié peut encore arriver après une révision. « Accepté » par le service push ne signifie ni livré, ni affiché, ni révisé. Aucun test synthétique n’a validé une notification sur le téléphone physique de l’utilisateur. Voir [PWA.md](PWA.md).

### Sauvegarde et restauration : raccord installé, premier run nocturne à vérifier

Le bilan opérationnel courant compte **133 tests réussis**, reproduits par le responsable d’intégration : sauvegarde/restauration, admission, timer, passerelle, préparation et récupération Mac, export exact du SHA source et transaction de retour arrière. Les responsables ont exercé les chemins Mac/Linux ; le moteur utilise de vrais GPG/zstd, des clés éphémères et des profils de fixture pour ses restaurations. Les contrôleurs de services de ces suites restent simulés ; ils ne constituent ni une sauvegarde du serveur de production, ni une répétition de son reboot complet.

**L’utilisateur a choisi de reprendre le mécanisme global existant du serveur, sans chiffrement supplémentaire.** Une sauvegarde globale LearnHarness a été créée et sa restauration validée. L’archive est présente à distance (environ 9,668 Go). La relecture indépendante complète des 9 668 362 331 octets distants et la comparaison SHA réussissent. **Le raccord au mécanisme global est installé (sortie 0), avec dry-run de production réussi, sans arrêt de service ni création de données. Le premier run nocturne avec ce raccord reste à vérifier.** Aucun nouveau backup complet n’a été relancé après cette installation ni après la connexion ChatGPT ; l’archive créée/restaurée et vérifiée à distance précède cette connexion. Aucune configuration d’une autre application n’est reproduite ici. Cette preuve n’est pas déduite des tests du moteur additionnel. Aucune clé supplémentaire, minuterie dédiée ni copie Mac n’est à activer. Les outils GPG/Mac déjà codés et la proposition sept quotidiennes/quatre hebdomadaires restent des alternatives non activées, pas la politique retenue. Le fichier exemple incomplet ne déclenche rien. Une restauration de test n’active pas un runtime ; elle révoque les anciennes autorités selon le contrat sans rejouer d’appel IA. Les commandes et limites sont documentées par leurs propriétaires dans [BACKUP_ENGINE.md](BACKUP_ENGINE.md) et [BACKUP_RESTORE.md](BACKUP_RESTORE.md).

Le raccord installé est un wrapper additif : il appelle d’abord le hook de base de données existant, puis celui de LearnHarness. L’estimateur tar est corrigé. Seuls `BEFORE_HOOK` et les exclusions exactes du live LearnHarness ont été modifiés ; cron, destination, rétention, seuils et choix humain `KEEP_LOCAL` sont conservés. Aucun chiffrement, timer dédié ou copie Mac n’a été ajouté. Les valeurs de configuration et les chemins privés ne sont pas publiés. Le projet LearnHarness du serveur occupe environ **300 Mio**, hors images Docker et archive globale.

Les nouveaux secrets de push, leases et sauvegarde restent exclus des images et traces de production par les garde-fous de packaging. La preuve d’intégration finale demande un build frais, le scan de toutes les traces/du standalone et les smokes hors réseau ; leur réussite de phase 1 ne doit pas être reportée par simple supposition sur la phase 2.

### Preuves ciblées et limites encore ouvertes

Les rapports de sous-chantiers indiquent : source/domaine 35 tests ; génération/admission 89 ; Flashcards 219 et adaptateur 5 ; séances courtes 43 combinés ; API 28 ; push/transport 37 et trois sondes ; passerelle/leases 29 et trois sondes ; correctif CSD login/handoff/déconnexion 44 ; worker cinq ; interfaces révision 14, rappels 27 (groupe historique de 71) et navigation 106. Ces groupes peuvent se recouper : aucun total global n’est déduit de leur somme. Le catalogue français comporte 1 541 entrées, ce qui n’est pas un nombre de tests.

La suite globale après le correctif du chat sans plan, avant le correctif Chrome, compte **5 956 tests Node : 5 954 réussis et deux ignorés, aucun échec ni annulation**. Le correctif retourne une liste de sources `200` avec `nodes: []` pour ce cas initial, sans assouplir la capture stricte ; ses 65 tests ciblés passent. La vraie leçon vide sans plan est couverte et une ancienne source disparue reste manquante. Le typecheck global et le lint ciblé du responsable passent ; la source déployée inclut ce correctif et ses contrôles indépendants passent. Le TypeScript global est propre ; le lint a zéro erreur et un avertissement préexistant dans `tests/source-name-ui.test.tsx`. La revue indépendante a exécuté **127 tests et deux sondes**, sans P1/P2 dans son périmètre, après correction des gardes de génération. Ce résultat ne signifie pas « zéro point ouvert » sur toute la livraison.

Le garde de packaging avait détecté un traçage de `data/` via `src/server/study-reminders/authority.ts`. Après correction minimale du pragma, **le build Next et `build-server` passent** : les **63 traces NFT de production** ne contiennent aucun chemin privé ni extérieur, et le garde standalone passe. Le cycle SSR des réglages a également été supprimé, et la pagination interne est vérifiée avec 123 nœuds. Ces résultats constituent de nouvelles preuves de phase 2, distinctes de l’historique de phase 1.

Le smoke compilé complet passe **deux fois**, avec cartes et FSRS natifs de fixtures, rejeu du reçu de notation, isolation A/B et exposition de la seule clé VAPID publique. Les deux serveurs comptent **zéro tentative de connexion externe**. L’audit UI statique strict ne relève aucun blocage. Le contrôle navigateur sur fixture compilée passe pour édition/sauvegarde/versions/historique, archivage/restauration, cartes associées, révision de trois minutes avec pause/reprise/révélation/notation/fin, recherche, paramètres et FR → EN → FR sans modifier les données. Aucune erreur JavaScript ni aucun débordement horizontal n’ont été observés à 390/768/1 280 px ; les cibles contrôlées mesurent au moins 44 px. Cela ne constitue pas une certification d’accessibilité ou une validation sur appareil physique. Les outils d’export exact du SHA et de retour arrière transactionnel sont figés et testés, selon [SOURCE_EXPORT.md](SOURCE_EXPORT.md) et [PHASE2_RELEASE.md](PHASE2_RELEASE.md), sans prétendre avoir exécuté un retour arrière réel en production ; **la phase 2 est déployée, avec transaction confirmée `COMMITTED`**. La connexion personnelle ChatGPT est depuis confirmée : fournisseur disponible, compte connecté, usage du plan activé, aucune erreur de connexion/catalogue et relais fermé avec raison `CONNECTED`. Aucun appel IA n’a été lancé par le responsable ; le modèle choisi et la qualité d’une vraie réponse restent à vérifier. Installation et push iOS/Android sur appareil physique restent à réaliser ; aucun secret fournisseur ni souscription personnelle n’est nécessaire aux tests synthétiques.

### Observations indépendantes de la livraison applicative

La livraison initiale de phase 2 utilise la source poussée `2adb8138f83e6d9444c31b2c25f716911077c681` avec images applicative `55037b9eae13` et passerelle `6da1909518cf`. Les contrôles indépendants de déploiement/livraison passent : quatre API Study en `200`, sources d’une vraie leçon vide en `200` avec `nodes: []`, statut rappels disponible sans appareil et calendrier désactivé.

Le redémarrage ciblé du runtime `owner` et de la passerelle conserve session, cours, titre, plugins, préférences et SSR. Les mutations invalides même origine retournent `400` et les mutations d’autre origine `403` ; les six fichiers contrôlés des autres profils restent inchangés. Ces observations ne prétendent valider ni un reboot hôte, ni un modèle réel ou une notification physique. Le scénario Chrome de login/logout avec purge et le handoff HTTPS sont validés séparément ci-dessus. La transaction est confirmée `COMMITTED` (sortie 0, marqueur `20261129-study-push-final`). La préférence `automaticGeneration=true` est appliquée et relue pour `owner`, sans modifier fournisseurs, consentements, rappels ni les six fichiers contrôlés des autres profils ; la création/restauration globale et le SHA distant indépendant sont validés. Le raccord est installé (sortie 0), son dry-run de production passe sans arrêt de service ni création de données, et son premier run nocturne reste à vérifier. Aucun nouveau backup complet n’a été relancé après installation ou connexion ChatGPT ; l’archive validée précède cette connexion. Aucun détail de configuration des autres applications n’est repris dans le dépôt. Le raccordement au mécanisme global (20 tests du hook, 18 tests de contrôle d’espace) est installé ; **son premier run nocturne reste à vérifier** ; voir [GLOBAL_BACKUP.md](GLOBAL_BACKUP.md) et [GLOBAL_BACKUP_AUDIT.md](GLOBAL_BACKUP_AUDIT.md). Ces tests ne prouvent pas l’activation récurrente du hook ; la preuve de création/restauration réelle est distincte.

### Entretien de l’espace de build

Le changement source poussé `6d3f2d23` ajoute l’outillage de stockage de build. Les 27 tests du helper et 16 tests du workflow reproduits par le responsable passent ; la revue indépendante ne relève aucun P1/P2 dans son périmètre. L’outil n’a supprimé aucune version d’image. Les 19 Go récupérés précédemment ne sont pas attribués à une exécution de cet outil. Voir [BUILD_WORKFLOW.md](BUILD_WORKFLOW.md) pour ses contrats et limites.
