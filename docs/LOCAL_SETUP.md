# Installation locale — LearnHarness personnel

État préparé le 29 novembre 2026 sur Mac Apple Silicon. La phase 2 est déployée et ses contrôles HTTP indépendants passent ; la transaction de livraison est confirmée `COMMITTED`. Les fiches, révisions courtes et rappels facultatifs s’ajoutent à l’interface mobile français/anglais et aux profils isolés. Base : LearnHarness `0.7.0`, commit upstream `2112f61f` (l’historique et la licence AGPL-3.0-only sont conservés).

**Audit mobile — validation finale de cet audit en cours :** le retour utilisateur sur l’ergonomie de la PWA iPhone reste ouvert. La PWA réellement installée a désormais été exercée sur simulateur iOS et émulateur Android, séparément de Safari iOS et de trois profils Playwright. Les correctifs sont en finition ; aucun déploiement mobile ni bilan final de cet audit n’est annoncé. Les preuves historiques à 390/768/1 280 px restent limitées à leurs scénarios. Aucun téléphone physique n’est accessible à l’équipe. Voir [MOBILE_VALIDATION.md](MOBILE_VALIDATION.md).

La suite globale de phase 2, avant le correctif Chrome décrit ci-dessous, compte 5 956 tests : 5 954 réussis, deux ignorés, aucun échec ni annulation. La livraison du correctif sans plan a été contrôlée sur le serveur : une vraie leçon vide retourne ses sources avec `200` et `nodes: []`. Les contrôles d’interaction navigateur décrits ci-dessous restent ceux de la fixture compilée, sans les confondre avec des essais sur téléphone physique.

## Audit mobile courant — validation finale de cet audit en cours

L’outillage est installé et reproductible : Appium 4.0.2 avec XCUITest 13.8.4 / UiAutomator2 10.4.1, diagnostics sans prérequis obligatoire manquant ; Playwright 1.65.1 et axe 4.14.1 à versions exactes, cache navigateurs standard partagé. `npm ci`, `plugins:setup` et le standalone v1 passent. La fixture isolée utilise 50 sessions, les flux natifs de leçon/Practice/checkpoint/fiche/révision, trois plugins et un fournisseur simulé sans clé sur loopback.

Le bilan complet v1 est **128 réussites, 41 échecs, 5 ignorés sur 174 cas**. Des prérequis du harnais ont été corrigés et des défauts natifs réels sont traités ; ce bilan reste un historique distinct des contrôles finaux attendus. PWA installées depuis leur icône sur simulateur iOS 27/iPhone 17 et émulateur Android 16/API 36/Chrome 133, Safari iOS séparé et trois profils Playwright ont été exercés. Les contrôles intermédiaires natifs passent sur Practice vide pour le premier focus Safari 411 px / PWA 443 px et PWA paysage 154 px avec brouillon conservé ; les zones sûres restent en cours de contrôle. Le dernier build reste à venir, notamment pour le déclencheur Extensions à 44 px. Aucun téléphone physique ni déploiement mobile nouveau n’est revendiqué.

Les résultats intermédiaires communiqués sont : axe V3 six groupes sur six, 72 états et zéro violation confirmée (`incomplete` séparés) ; suite globale de 6 002 tests dont 6 000 réussis et deux ignorés ; harnais de lecture 12/12 avec vraie molette Chromium, prérequis géométrique synthétique WebKit et swipes réels via Appium uniquement. Les chiffres et le hash finaux attendent la validation du dernier paquet. Flashcards reste à 40 rem, l’option 51 rem attendant la décision de l’utilisateur et la lisibilité restant à confirmer.

Le protocole et les limites sont suivis dans [MOBILE_VALIDATION.md](MOBILE_VALIDATION.md) ; l’installation de l’outillage dans [MOBILE_QA_SETUP.md](MOBILE_QA_SETUP.md). Les contrôles distants des scripts d’exploitation (203 tests : 189 réussis, 14 ignorés liés à GNU) gardent la passerelle `17a050580426` inchangée. Ils ne remplacent pas la recette mobile finale.

## Dépôt et environnement

- Fork : [mmr94/learnharness](https://github.com/mmr94/learnharness)
- Copie locale : `/Users/mr/dev/learn`.
- `origin` : fork personnel ; `upstream` : `https://github.com/amosblomqvist/learnharness.git`.
- Branche de travail : `dev/personal-learning-setup`.
- Node : `26.13.1` arm64 via nvm, déclaré dans `.nvmrc` ; npm `11.20.0`. La CI upstream utilise Node 26. Node 22 était disponible initialement mais n’est pas la version retenue pour cette installation.
- Codex CLI installé : `0.153.4`. Il n’est pas un fournisseur CLI natif de cette version de LearnHarness.
- Claude Code installé lors de l’audit : `2.1.234` ; le contrat LearnHarness exige au moins `2.1.259`. Il reste désactivé dans l’application jusqu’à une mise à jour et une vérification du mode de facturation.

## Installation reproductible

Dans un terminal ordinaire :

```sh
cd /Users/mr/dev/learn
source ~/.nvm/nvm.sh
nvm install
nvm use
npm ci
npm run plugins:setup
npm run dev
```

Les trois commandes d’installation/lancement sont bien celles du code actuel. `plugins:setup` génère les SDK locaux ignorés puis installe les dépendances verrouillées des projets d’extensions. `dev` prépare les quatre paquets core et le guide d’écriture de plugins avant de démarrer Next sur **http://localhost:3000**.

Aucune clé n’est nécessaire pour ouvrir l’interface. Le serveur écoute sur localhost ; ne pas ajouter `-H 0.0.0.0` pour résoudre un problème d’accès mobile public.

L’aperçu demandé pendant cette installation utilise **http://localhost:58991**, démarré avec `npm run dev -- --port 58991`. Le port par défaut reste 3000 pour un prochain lancement. Ne pas démarrer un second serveur sur le même profil pendant que cet aperçu tourne.

Sur ce poste, le bac à sable d’exécution de l’agent ne pouvait pas écrire dans le cache npm utilisateur. La solution employée, sans changement de propriétaire ni sudo, est un cache distinct :

```sh
npm_config_cache=/tmp/learnharness-npm-cache npm ci
npm_config_cache=/tmp/learnharness-npm-cache npm run plugins:setup
```

Electron 44 distribue son binaire à la demande. Pour le préparer explicitement avec un cache inscriptible :

```sh
electron_config_cache=/tmp/learnharness-electron-cache node node_modules/electron/install.js
```

Attention à la casse exacte de `electron_config_cache`. Le premier essai avec une autre variable laissait Electron utiliser `~/Library/Caches/electron`. Le binaire est ensuite installé dans `node_modules/electron/dist/`.

Le lancement Next dans le bac à sable agent a nécessité l’autorisation d’accès aux notifications de fichiers macOS (FSEvents). Ce n’est pas une modification du code ni une opération sudo à reproduire dans un terminal normal.

## Profils et variables d’environnement

Le fichier privé `.env.local`, ignoré par Git, configure ce poste :

```dotenv
NEXT_TELEMETRY_DISABLED=1
LH_DATA_DIR=/Users/mr/dev/learn/data/personal
```

Le profil personnel est isolé du `data/` de référence que certains tests upstream utilisent. `.env.example` fournit un exemple non secret pour les autres installations. Ne pas copier `.env.local` dans une image Docker.

| Élément | Emplacement local |
| --- | --- |
| Conversations, parcours, usage et images | `data/personal/chats/*.json` |
| Tâches persistantes | `data/personal/jobs/*.json` |
| Propositions, raisonnements, sources et couverture | `data/personal/graph/` |
| Réglages et instructions personnalisées | `data/personal/settings.json`, `prompts/` |
| Données des extensions core, cartes et échéances FSRS | `data/personal/core-plugin-data/<id>/` |
| Checkpoints, fiches et versions de phase 2 | `data/personal/study/state.json` |
| Admissions de génération, reçus de cartes et séances courtes | `data/personal/study/{generation,card-links,reviews,checkpoints}/` |
| Extensions communautaires | `data/personal/plugins/<id>/{dist,data}/` |
| Clés et liaison serveur personnalisé | `auth.json` à la racine, sauf `LH_AUTH_FILE` explicite |
| Connexions par abonnement | `chatgpt-credentials.json`, `github-copilot-credentials.json`, `xai-credentials.json`, à côté de `LH_AUTH_FILE` |
| Préférences, appareils et tâches push de phase 2 | `.env.study-reminders.json`, à côté de `LH_AUTH_FILE` |
| Clés Web Push privées de phase 2 | `.env.study-webpush`, à côté de `LH_AUTH_FILE` |

Les fichiers d’authentification sont du JSON privé à permissions restrictives, **pas un coffre chiffré**. Ne jamais afficher leur contenu dans des logs ou les inclure dans Git. Un seul serveur doit écrire dans un même profil. La version desktop distribuée utilise son propre profil sous `~/Library/Application Support/LearnHarness/`, distinct de ce profil de développement.

Les clés issues de l’environnement peuvent prendre priorité sur celles enregistrées. Lors de l’installation, aucune variable de clé des fournisseurs examinés n’était présente ; aucune clé API payante n’a été ajoutée. Ne jamais imprimer leurs valeurs pour diagnostiquer un problème.

## Web, Mac et téléphone

- `npm run dev` : application web sur le Mac.
- `npm run desktop:dev` : même interface avec enveloppe Electron ; le serveur de développement utilise les connexions web. Attendre l’arrêt du serveur précédent pour éviter deux propriétaires du profil ou un conflit de port.
- `npm run build`, puis `npm start` : version web compilée.
- `npm run desktop:dist` : distribution macOS signée/notariée de l’auteur, avec prérequis spécifiques ; ce n’est pas une commande de packaging personnel sans configuration.

L’interface mobile est la même application web. Le serveur distant est la source commune des cours et réglages des appareils connectés au même compte ; les profils Mac de développement et serveur restent distincts. Aucun profil personnel local n’est copié automatiquement sur le serveur.

Le français est le choix initial du fork ; **Général → Langue de l’interface** permet de revenir à l’anglais. Le cookie `lh-locale` est propre à chaque navigateur. Les leçons, réponses, titres personnels et code ne sont pas réécrits pendant la bascule. Voir [PWA.md](PWA.md) pour l’ajout à l’écran d’accueil et ses limites réelles.

## Extensions demandées

Flashcards, Drawing Pad et Rich Code Blocks sont activés dans le profil préparé. Le rendu des schémas techniques (TikZ/CircuitikZ/PGFPlots) est activé dans Rich Code Blocks. Coding Questions reste disponible dans les extensions intégrées, désactivé jusqu’à un choix explicite.

L’activation des extensions ne lance pas de génération IA. Flashcards demande un modèle lors de la génération, puis révise les cartes enregistrées avec FSRS-6 sans nouvel appel modèle. Drawing Pad fournit les images de raisonnement ; Rich Code Blocks rend des schémas statiques. Les modules sont du code de confiance avec les droits du processus, pas des extensions isolées.

## Phase 2 — fiches, séances courtes et rappels

Le code des fonctionnalités suivantes est présent dans la branche. Leurs contrats, services et paquet compilé sont **validés hors production**, et les contrôles HTTP indépendants passent sur la version déployée. Les interactions navigateur ont été exercées sur fixture compilée, sans prétendre avoir répété ces manipulations sur un téléphone de production. Le contrat de source est dans [STUDY_CONTRACT.md](STUDY_CONTRACT.md) ; le bilan d’intégration est tenu séparément dans [STUDY_VALIDATION.md](STUDY_VALIDATION.md).

1. **Fiches pratiques** : le tuteur peut proposer un checkpoint rattaché à un nœud réel du parcours et à des messages/réponses sauvegardés. Le checkpoint reste proposé jusqu’à une confirmation humaine explicite. La décision utilisateur est arrêtée : **l’IA propose la fin d’étape, l’humain valide, puis la fiche est générée automatiquement**. Aucun tour terminé ne confirme à lui seul la compréhension. Une réponse libre ou un résultat de plugin peut rester « non évalué ».
2. **Édition et provenance** : chaque fiche conserve ses versions, son digest de source et ses preuves. Une édition concurrente ou une source modifiée bloque une application tardive au lieu d’écraser le travail manuel. Les textes de l’apprenant, formules, titres et extraits de code restent littéraux pendant un changement de langue. L’archivage est réversible.
3. **Génération** : création manuelle ou option automatique désactivée par défaut pour les autres comptes. L’option `automaticGeneration=true` est appliquée pour `owner`, puis relue via l’API après écriture avec contrôle de révision. Après confirmation du checkpoint, l’option utilise le modèle **Économique** du compte et le consentement natif d’utilisation en arrière-plan. La file accepte au plus dix travaux en attente et un actif. Les admissions et résultats sont persistants ; un redémarrage marque une exécution interrompue sans rejouer automatiquement l’appel de modèle. L’accord sur ce réglage ne connecte aucun fournisseur et ne donne pas le consentement d’arrière-plan à sa place. Aucune connexion IA n’a été créée par cette fonctionnalité pendant les validations.
4. **Cartes** : l’import explicite des propositions de cartes est idempotent et conserve les reçus. Il réutilise Flashcards et son ordonnanceur FSRS existant ; il ne remet pas à zéro les échéances ni l’historique des cartes déjà présentes et n’écrit pas de maîtrise dans le graphe.
5. **Réviser** : la page `/review` propose 3, 5 ou 10 minutes de temps actif. Un bail d’activité de 15 secondes borne le temps imputé en cas de disparition du navigateur. Pause, reprise et redémarrage n’ajoutent aucune note automatiquement. Une notation dont l’acquittement est incertain reste en attente de réconciliation avant de passer à une autre carte.
6. **Rappels** : l’accord sur le calendrier et l’activation de chaque appareil sont deux actions séparées. Aucune heure d’envoi n’est présélectionnée comme autorisation. Le service ne rappelle que les révisions déjà dues, avec jours, fuseau, heures calmes et report. Il nécessite l’autorité fraîche du compte, d’une durée maximale de 30 secondes, et une souscription privée ; il ne déclenche pas de modèle IA. Les conditions d’installation/permission et la distinction entre acceptation et livraison sont dans [PWA.md](PWA.md).

Le parcours « chapitre → checkpoint → fiche → cartes → révision → exercice de transfert » structure les liens, sans annoncer que l’apprenant maîtrise une compétence. Une vraie séance avec tuteur connecté et les notifications sur téléphone physique restent à vérifier après mise en service de la phase 2.

## Sauvegardes — raccord installé, premier run nocturne à vérifier

**Décision utilisateur : reprendre le mécanisme global de sauvegarde déjà présent sur le serveur, sans chiffrement supplémentaire.** Une sauvegarde globale LearnHarness a été créée et sa restauration validée. L’archive est présente à distance (environ 9,668 Go). La relecture indépendante complète des 9 668 362 331 octets distants et la comparaison SHA réussissent. **Le raccord au mécanisme global est installé (sortie 0), avec dry-run de production réussi, sans arrêt de service ni création de données. Le premier run nocturne avec ce raccord reste à vérifier.** Aucun nouveau backup complet n’a été relancé après cette installation ni après la connexion ChatGPT ; l’archive créée/restaurée et vérifiée à distance précède cette connexion. Aucune configuration d’une autre application n’est reproduite ici.

Le raccord installé est un wrapper additif : il appelle d’abord le hook de base de données existant, puis celui de LearnHarness. L’estimateur tar est corrigé. Seuls `BEFORE_HOOK` et les exclusions exactes du live LearnHarness ont été modifiés ; cron, destination, rétention, seuils et choix humain `KEEP_LOCAL` sont conservés. Aucun chiffrement, timer dédié ou copie Mac n’a été ajouté. Les valeurs de configuration et les chemins privés ne sont pas publiés. Le projet LearnHarness du serveur occupe environ **300 Mio**, hors images Docker et archive globale.

Le moteur additionnel de sauvegarde chiffrée et de restauration isolée est implémenté comme alternative non activée, ainsi que les outils Mac associés. Le bilan opérationnel courant comporte **133 tests réussis**, reproduits par le responsable d’intégration : sauvegarde/restauration, admission, timer, passerelle, préparation et récupération Mac, export exact du SHA source et transaction de retour arrière. Les responsables ont exercé les contrôles Mac/Linux ; les restaurations utilisent de vrais GPG/zstd, une clé éphémère et des fixtures, sans sauvegarder le profil de production. Voir [BACKUP_ENGINE.md](BACKUP_ENGINE.md) pour les commandes et bornes et [BACKUP_RESTORE.md](BACKUP_RESTORE.md) pour les décisions d’exploitation.

Aucune clé supplémentaire, minuterie dédiée ni copie Mac n’est à activer pour ce choix. La proposition antérieure de sept sauvegardes quotidiennes/quatre hebdomadaires et d’une clé GPG supplémentaire **n’est pas la politique retenue**. La preuve de création/restauration, la présence distante et son SHA indépendant après lecture complète sont acquis ; ils ne remplacent pas la vérification du premier run nocturne du raccord désormais installé.

La restauration de contrôle produit un profil isolé et ne l’active pas en production. Le raccordement au mécanisme global (23 tests du hook, 18 tests de contrôle d’espace) est installé ; **son premier run nocturne reste à vérifier** ; voir [GLOBAL_BACKUP.md](GLOBAL_BACKUP.md) et [GLOBAL_BACKUP_AUDIT.md](GLOBAL_BACKUP_AUDIT.md). Ces tests sont distincts de la création/restauration réelle désormais validée ; ils ne prouvent pas l’activation récurrente du hook. La reprise d’une sauvegarde doit révoquer les anciennes autorités applicatives, sessions, handoffs et leases selon le contrat, sans rejouer de génération IA.

## Premier parcours et validation pédagogique

La session native **« Électronique et informatique embarquée — du circuit électrique au firmware »** a été préparée sans inventer de diagnostic ou de leçon. Le programme et le texte d’ouverture prêt à envoyer sont dans [PARCOURS_EMBARQUE.md](PARCOURS_EMBARQUE.md).

Après connexion IA, ouvrir cette session, envoyer le texte d’ouverture et répondre au diagnostic. Le tuteur doit construire le parcours à partir de ce niveau réel. Pour chaque étape : expliquer son raisonnement, répondre aux vérifications, pratiquer puis reprendre la session après fermeture.

L’analyse source et les régressions couvrent les mécanismes suivants : prober → plan → teacher, questions progressives, correction pédagogique par instructions, pratique séparée, stockage des échanges et extraction en graphe. **Le graphe stocke des propositions et raisonnements, pas un score de maîtrise.** Une connaissance enseignée n’est pas une preuve de rétention ou d’exécution réussie.

## Qualité et résultats

Les commandes upstream sont conservées :

```sh
npm test
npm run typecheck
npm run lint
npm run build
python3 -B -m unittest discover -s tests/skills -v
```

Ne pas lancer le build pendant les tests ou des scripts qui modifient le profil de données. Le premier build parallèle aux tests a rencontré un fichier de données temporaire disparu pendant la copie standalone ; cela a déclenché une investigation de la trace instrumentation.

Les premiers contrôles avant les évolutions mobile/i18n : typecheck et lint réussis ; 53 tests Python réussis ; suite Node initiale de 5580 tests (5575 réussis, 2 ignorés, 1 échec de permission et 2 annulations liées au binaire Electron). Le test de lecture a ensuite réussi avec les permissions nécessaires (10/10) et les deux tests du helper Electron ont réussi après installation du binaire.

**Référence de phase 1, avant intégration de la phase 2 :** 5 688 tests Node, dont 5 686 réussis et 2 ignorés, aucun échec ni annulation. Typecheck global et lint réussis (un avertissement upstream dans une fixture utilisant `<head>`). Le build Next, le chargement hors réseau des fournisseurs natifs (595 modules, aucune tentative réseau) et le démarrage de la distribution standalone hors du dépôt ont réussi. La distribution et les traces de production ont été contrôlées sans données privées embarquées. Le contrôle des comptes couvre 69 tests dédiés et six sondes indépendantes, dont révocation des sessions, accès croisés et libération des connexions interrompues. Les rapports ciblés sont dans [MOBILE_VALIDATION.md](MOBILE_VALIDATION.md), [I18N_COVERAGE.md](I18N_COVERAGE.md), [PWA.md](PWA.md) et [SECURITY_LOCAL_AUDIT.md](SECURITY_LOCAL_AUDIT.md). Les observations du serveur réel figurent dans [DEPLOYMENT.md](DEPLOYMENT.md).

### Validation de la phase 2 — contrôles locaux et livraison confirmée

Les responsables des sous-chantiers ont communiqué les résultats suivants. Ces groupes peuvent se recouper : **ne pas les additionner pour fabriquer un total global**. La suite globale après le correctif du chat sans plan, avant le correctif Chrome, compte **5 956 tests Node : 5 954 réussis, 2 ignorés, aucun échec ni annulation**. Le TypeScript global est propre ; le lint compte zéro erreur et un avertissement préexistant dans `tests/source-name-ui.test.tsx`. L’audit UI statique strict ne relève aucun blocage. Le bilan détaillé est suivi dans [STUDY_VALIDATION.md](STUDY_VALIDATION.md).

| Périmètre ciblé | Résultat communiqué |
| --- | --- |
| Sources et domaine des fiches | 35 tests |
| Génération et admission | 89 tests |
| Flashcards existant et adaptateur | 219 tests + 5 tests d’adaptateur |
| Séances courtes et reprise native | 43 tests combinés |
| API des fiches/révisions | 28 tests |
| Service/transport push | 37 tests et 3 sondes |
| Passerelle et authority leases | 29 tests et 3 sondes ; correctif login/handoff/déconnexion CSD : 44 tests ; service worker : 5 tests |
| Interfaces | Révision : 14 tests ; rappels : 27 tests (groupe historique de 71) ; navigation : 106 tests |
| Catalogue français | 1 541 entrées, nombre de traductions et non nombre de tests |
| Exploitation et sauvegarde/restauration | 133 tests réussis, reproduits par le responsable d’intégration, incluant export exact du SHA source et transaction de retour arrière ; aucun mécanisme additionnel de sauvegarde activé |
| Revue indépendante de phase 2 | 127 tests et 2 sondes ; aucun point P1/P2 dans le périmètre revu |

Le correctif du cas initial « chat sans plan » retourne désormais `200` avec `nodes: []` pour la liste des sources, sans assouplir la capture stricte ; ses 65 tests ciblés passent. La vraie leçon vide sans plan retourne cette liste vide ; une ancienne source disparue reste signalée comme manquante. Le typecheck global du responsable et le lint ciblé passent ; le correctif est présent dans la source déployée contrôlée.

Le **build Next et `build-server` passent** pour le paquet précédemment contrôlé. Après correction du pragma de traçage dans `authority.ts`, les **63 traces NFT de production** ne contiennent aucun chemin privé ni extérieur, et le garde standalone passe. Le cycle SSR des réglages a été supprimé ; la pagination est couverte avec 123 nœuds. Le smoke compilé complet passe **deux fois** avec les vraies cartes/échéances FSRS de fixtures, rejeu du reçu de notation et isolation de deux profils. Seule la clé VAPID publique est exposée et les deux serveurs comptent **zéro tentative externe**. Ces contrôles hors production ne configurent aucun fournisseur réel.

Le contrôle navigateur sur une **fixture compilée passe** : édition, sauvegarde, versions et historique des fiches, archivage/restauration, cartes associées, séance de trois minutes avec pause/reprise, révélation, notation et fin, historique des révisions, recherche, accès aux paramètres depuis la nouvelle page et bascule FR → EN → FR sans modifier les données. Aucune erreur JavaScript ni aucun débordement horizontal n’a été observé aux largeurs 390, 768 et 1 280 px ; les cibles contrôlées mesurent au moins 44 px. Les outils d’export exact du SHA source et de retour arrière transactionnel sont figés et testés ; voir [SOURCE_EXPORT.md](SOURCE_EXPORT.md) et [PHASE2_RELEASE.md](PHASE2_RELEASE.md). Cela ne prouve pas un retour arrière réel en production. Les résultats ci-dessus décrivent le code et les fixtures compilées ; les observations de production sont consignées séparément ci-dessous.

La connexion dans Chrome en HTTPS de production est vérifiée : portail central → handoff → origine personnelle, puis présence de l’espace et du cours, sans publier leurs identifiants ou titres. Le correctif poussé `4edda33e` remplace la politique HTML `no-referrer` qui amenait Chrome à envoyer `Origin: null` par `strict-origin`, dans la passerelle et les deux configurations Nginx. La passerelle alignée est active (image `17a050580426`, révision `4edda33e`) ; les réponses publiques du portail et de l’origine personnelle présentent `strict-origin` aux deux niveaux Nginx/passerelle. Le backend, l’image applicative et le marqueur de livraison phase 2 restent inchangés. Cette correction conserve les contrôles d’origine, elle n’autorise pas les requêtes d’origine nulle.

Une nouvelle fixture Chrome authentifiée valide séparément le contrat de purge : après login direct, `Clear-Site-Data: "cache"` conserve un worker enregistré (un enregistrement, permission `default`) ; après logout, `"cache", "storage"` laisse zéro worker et l’API retourne `401`. L’ancienne limite du harnais `403` est donc levée pour ce scénario synthétique. Le handoff intersite de la fixture `.localhost` reste volontairement refusé ; le handoff réel est validé en HTTPS de production. Ces essais ne créent ni souscription ni notification réelle. Les 45 tests ciblés de la passerelle et les 33 tests multiutilisateur/Study Push reproduits par le responsable passent, avec typecheck/lint sans erreur et un avertissement préexistant.

Ces résultats couvrent les contrats exercés avec des données synthétiques ; ils ne démontrent pas la compréhension d’un apprenant, l’éligibilité d’un compte fournisseur ou l’affichage d’une notification sur un téléphone physique. Les validations IA réelles sont volontairement gardées pour la dernière étape ci-dessous.

Aucun appel à un modèle payant n’est requis par les suites automatiques. Les doubles/fournisseurs simulés ne valident ni l’abonnement réel ni la qualité pédagogique d’un tuteur.

## Livraison de phase 2 — contrôles indépendants réussis, transaction confirmée `COMMITTED`

La livraison initiale de phase 2 provient de la source poussée `2adb8138f83e6d9444c31b2c25f716911077c681`, avec images applicative `55037b9eae13` et passerelle `6da1909518cf`. Les vérifications indépendantes de déploiement et de livraison réussissent. Les quatre API Study contrôlées retournent `200`, y compris les sources d’un vrai cours vide (`nodes: []`). Le statut des rappels est disponible, sans appareil enregistré et avec calendrier désactivé.

Un redémarrage ciblé du runtime `owner` et de la passerelle réussit : session, cours, titre, plugins, préférences et rendu SSR persistent. Une mutation invalide depuis la même origine retourne `400` ; une mutation issue d’une autre origine retourne `403`. Les six fichiers contrôlés des autres profils restent inchangés. Aucune valeur de session, clé, souscription ou configuration privée d’une autre application n’est publiée dans ce bilan.

La transaction de livraison est confirmée `COMMITTED` (sortie 0, marqueur `20261129-study-push-final`) et la préférence `automaticGeneration=true` de `owner` est appliquée puis relue via l’API avec contrôle de révision. Fournisseurs, consentements, rappels et six fichiers contrôlés des autres profils restent inchangés. Ce redémarrage ciblé n’est pas un reboot de l’hôte. Une sauvegarde globale LearnHarness a été créée et sa restauration validée. L’archive est présente à distance (environ 9,668 Go). La relecture indépendante complète des 9 668 362 331 octets distants et la comparaison SHA réussissent. **Le raccord au mécanisme global est installé (sortie 0), avec dry-run de production réussi, sans arrêt de service ni création de données. Le premier run nocturne avec ce raccord reste à vérifier.** Aucun nouveau backup complet n’a été relancé après cette installation ni après la connexion ChatGPT ; l’archive créée/restaurée et vérifiée à distance précède cette connexion. Aucune configuration d’une autre application n’est reproduite ici. La connexion ChatGPT est désormais confirmée ; une vraie réponse, les notifications et les téléphones physiques restent non vérifiés. Les classes de preuves et la procédure sont décrites dans [DEPLOYMENT.md](DEPLOYMENT.md) et [PHASE2_RELEASE.md](PHASE2_RELEASE.md).

## Entretien de l’espace de build

Le changement source poussé `6d3f2d23` ajoute l’outillage de stockage de build. Les 27 tests du helper et 16 tests du workflow reproduits par le responsable passent ; la revue indépendante ne relève aucun P1/P2 dans son périmètre. L’outil n’a supprimé aucune version d’image. Les 19 Go récupérés précédemment ne sont pas attribués à une exécution de cet outil. Voir [BUILD_WORKFLOW.md](BUILD_WORKFLOW.md) pour ses contrats et limites.

## Synchroniser le fork

Conserver `main` proche de l’upstream et les adaptations sur la branche personnelle. Avant d’intégrer une mise à jour, vérifier l’arbre de travail et sauvegarder le profil complet (données **et** fichiers d’authentification séparés) dans un emplacement privé.

```sh
git status
git fetch upstream
git log --oneline HEAD..upstream/main
git diff HEAD...upstream/main -- package.json package-lock.json src/core/plugins.ts
# Depuis une branche propre de travail :
git merge upstream/main
npm ci
npm run plugins:setup
npm run typecheck
npm test
npm run lint
npm run build
```

Résoudre les conflits sans écraser les changements personnels ; inspecter les contrats des plugins et les formats de données. Tester sur une copie privée isolée avant d’ouvrir un profil existant avec une nouvelle version. Une sauvegarde de code n’est pas une sauvegarde de progression.

Pour les mises à jour de production : nouvelle version/image, vérifications, sauvegarde du profil, remplacement contrôlé d’un seul service et procédure de retour documentée dans [DEPLOYMENT.md](DEPLOYMENT.md). Ne jamais force-push pour se synchroniser.

## Sécurité et périmètre

Le mode web upstream n’a pas de login. Les protections Host/same-origin réduisent rebinding et requêtes croisées, sans identifier les utilisateurs. Ne pas publier son port brut. Sur Mimtech, la passerelle du fork identifie les comptes avec des sessions sécurisées et HTTPS. Le portail `learning.mimtech.fr` distribue les connexions ; chaque compte utilise sa propre origine, par exemple `owner.learning.mimtech.fr`, et un conteneur, profil, réseau et fournisseurs IA distincts. Les comptes sont administrés par CLI dans un `users.json` privé contenant des hachages scrypt, sans inscription publique. Voir [MULTIUSER_DESIGN.md](MULTIUSER_DESIGN.md) et [DEPLOYMENT.md](DEPLOYMENT.md).

Le code actuel possède une restriction facultative des dossiers sources sous **Agent → Outils → Accès aux fichiers** (`src/core/file-access.ts`, `src/server/file-access.ts`), en complément des chemins sensibles refusés. Certaines descriptions upstream ne reflètent pas encore cette préférence. Cette limite de lecture ne s’étend pas automatiquement aux processus arbitraires d’un plugin.

Ne jamais activer de capture brute de fournisseurs pour un simple diagnostic. Les répertoires générés, les clés, les conversations et `.env.local` restent exclus de Git. La distribution standalone doit passer les refus de fuite de données de `scripts/build-server.mjs`.

## Dernière étape — connexion ChatGPT confirmée, réponse réelle à vérifier

La connexion personnelle ChatGPT est confirmée : fournisseur disponible, aucune connexion en attente, compte actif connecté, usage du plan activé, aucune erreur de connexion ni de catalogue (`available=true`, `pending=false`, `connected=true`, `planEnabled=true`, `error=null`, `catalogError=null`). Le relais temporaire est fermé avec la raison `CONNECTED`. Aucune valeur d’identité ou d’authentification n’est publiée.

Le responsable n’a lancé aucun appel IA : la qualité d’une vraie réponse et le modèle choisi restent à vérifier, sans les déduire de ces statuts. Chaque compte utilise exclusivement ses propres modèles, clés, quotas et consentements. La sélection des modèles et le consentement d’arrière-plan restent des choix personnels distincts.

### ChatGPT — priorité

Le code actuel prend en charge **Sign in with ChatGPT dans le serveur web/dev et dans Electron**. Il utilise un client OAuth propre à LearnHarness, le consentement du compte et les limites du plan. Il ne reprend pas l’authentification de Codex et n’a pas de repli automatique vers une clé API.

1. Ouvrir **Réglages → Fournisseurs → Continuer avec ChatGPT** sur le Mac qui héberge le serveur local.
2. Terminer personnellement l’authentification chez OpenAI et vérifier l’autorisation d’utilisation du plan dans le consentement.
3. Choisir explicitement les modèles **Puissant**, **Économique** et **Vision** dans les modèles accessibles au compte.
4. Vérifier le consentement d’utilisation en arrière-plan pour l’extraction/recherche/génération de cartes. Il est indépendant d’une simple connexion au compte.
5. Envoyer une demande simple au tuteur, par exemple « Explique en français ce que mesure une tension électrique et pose-moi une question courte. »

L’éligibilité du compte, le quota et la qualité d’une réponse réelle ne sont pas établis par les tests à fournisseurs simulés. En cas de refus, conserver le message et réparer la connexion ; ne pas sélectionner automatiquement un fournisseur API.

Sources officielles : [SIWC pour applications open source](https://developers.openai.com/siwc/token-sharing-open-source), [enregistrement et connexion](https://developers.openai.com/siwc/token-sharing-open-source/sign-in), [conditions d’utilisation de SIWC](https://openai.com/policies/sign-in-with-chatgpt-terms/). L’utilisation du plan par une application locale ou un runtime que l’utilisateur contrôle reste soumise aux permissions et à l’éligibilité publiées.

Pour le serveur Mimtech, le callback loopback s’exécute sur **le serveur**, pas sur le téléphone. Utiliser la procédure de tunnel dédiée dans [REMOTE_AUTH.md](REMOTE_AUTH.md) ; aucune copie de tokens depuis une autre application.

### Claude Code — solution secondaire

L’intégration invoque le binaire officiel non modifié installé **sur la machine du serveur**, via un pont MCP local. Le CLI installé sur le Mac n’est pas disponible dans le conteneur Linux distant. La version Mac relevée est trop ancienne pour le contrat actuel.

Après mise à jour officielle, vérifier la version, la connexion native et `/status`, puis activer **Fournisseurs → CLI externe → Claude Code**. Ne pas extraire de tokens de `~/.claude` ou modifier les mécanismes d’authentification. Une clé `ANTHROPIC_API_KEY` présente dans l’environnement peut entraîner une facturation API même avec un abonnement : cette connexion n’est pas une garantie « abonnement uniquement ».

Références : [guide du dépôt](claude-code.md), [authentification et variables API](https://support.claude.com/en/articles/12304248-manage-api-key-environment-variables-in-claude-code), [conditions officielles Claude Code](https://code.claude.com/docs/en/legal-and-compliance).

### Ollama et serveur compatible OpenAI — facultatif

Aucun backend Ollama n’était installé/détecté pendant cette mission. Le fournisseur natif **Serveur personnalisé** accepte une URL complète telle que `http://localhost:11434/v1`, sans ajout automatique de `/v1`, avec authentification sans clé ou clé explicitement liée à cette URL. Il ne télécharge pas de modèles.

Sur Mimtech, `localhost` désigne le conteneur du compte, où Ollama n’est pas installé. Le loopback interne reste disponible pour les callbacks natifs. Les sorties vers l’hôte, le LAN et les autres runtimes sont bloquées ; seules les sorties DNS et HTTPS public sur 443 sont autorisées. Un Ollama sur le Mac ou l’hôte demande donc une exception réseau explicite administrée, actuellement absente. La recherche web « Ollama » utilise un service hébergé distinct du serveur local d’inférence. Les coûts inconnus ne doivent jamais être présentés comme gratuits. Voir [custom-providers.md](custom-providers.md).
