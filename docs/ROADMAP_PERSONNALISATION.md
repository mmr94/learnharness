# Personnaliser LearnHarness sans alourdir le fork

Cette feuille de route distingue les capacités livrées et les évolutions. La phase 2 est déployée et ses contrôles indépendants passent, avec transaction de livraison confirmée `COMMITTED`. Fiches, révisions courtes et service de rappels sont implémentés ; la connexion ChatGPT est confirmée, tandis qu’une vraie réponse et les notifications restent à vérifier. Wokwi, les outils ESP32, un système de maîtrise des compétences et une application mobile native ne sont pas installés par ces travaux. Les résultats effectifs figurent dans [LOCAL_SETUP.md](LOCAL_SETUP.md) et [DEPLOYMENT.md](DEPLOYMENT.md). Le premier programme est prêt dans [PARCOURS_EMBARQUE.md](PARCOURS_EMBARQUE.md).

**Audit mobile — validation finale de cet audit en cours :** le retour utilisateur sur l’ergonomie de la PWA iPhone reste ouvert. La PWA réellement installée a désormais été exercée sur simulateur iOS et émulateur Android, séparément de Safari iOS et de trois profils Playwright. Les correctifs sont en finition ; aucun déploiement mobile ni bilan final de cet audit n’est annoncé. Les preuves historiques à 390/768/1 280 px restent limitées à leurs scénarios. Aucun téléphone physique n’est accessible à l’équipe. Voir [MOBILE_VALIDATION.md](MOBILE_VALIDATION.md).


La suite globale de phase 2, avant le correctif Chrome décrit ci-dessous, compte 5 956 tests : 5 954 réussis, deux ignorés, aucun échec ni annulation. La livraison du correctif sans plan a été contrôlée sur le serveur : une vraie leçon vide retourne ses sources avec `200` et `nodes: []`. Les contrôles d’interaction navigateur décrits ci-dessous restent ceux de la fixture compilée, sans les confondre avec des essais sur téléphone physique.

**Hébergement livré pendant la mission :** des comptes privés administrés manuellement, avec une passerelle de sessions et une instance/conteneur LearnHarness par utilisateur. Chaque compte possède ses cours, graphe, cartes/échéances FSRS, réglages, credentials et modèles IA. Les contrôles automatisés et les tests HTTPS réels de deux comptes synthétiques ont vérifié les refus d’accès croisés ; les cours et extensions persistent après redémarrage. Voir [MULTIUSER_DESIGN.md](MULTIUSER_DESIGN.md) et les preuves de livraison dans [DEPLOYMENT.md](DEPLOYMENT.md).

## Priorité actuelle — clôturer la validation finale de cet audit mobile

**Validation finale de cet audit en cours.** Les PWA réellement installées sur simulateur iOS et émulateur Android, Safari iOS distinct et trois profils Playwright sont maintenant exercés avec une fixture native isolée sans IA réelle. La collecte v1 reste **174 cas : 128 réussis, 41 échoués, 5 ignorés** ; les prérequis de test corrigés et les changements sources ne permettent pas de présenter cette version comme validée.

Les travaux portent sur les menus bornés au viewport visuel, les cibles tactiles, les dialogues/tiroirs et statistiques, le dessin et ses commandes, l’arborescence au clavier et les contrastes approuvés. Les contrôles intermédiaires natifs passent sur Practice vide pour le premier focus Safari 411 px / PWA 443 px et PWA paysage 154 px, brouillon conservé. Les zones sûres sont encore vérifiées ; le dernier build reste à venir, notamment pour le déclencheur Extensions à 44 px. La politique Tab upstream et la référence de dessin fixe déplaçable sont conservées, sans nouvelle règle d’autozoom. Les résultats axe incomplets et les validations clavier natives restent distincts ; aucune conformité AA globale n’est annoncée.

Les résultats intermédiaires communiqués couvrent axe V3 (six groupes, 72 états, zéro violation confirmée, `incomplete` séparés), une suite globale de 6 002 tests (6 000 réussis, deux ignorés) et 12 contrôles de lecture. Une vraie molette est exercée sous Chromium ; le prérequis WebKit est géométrique et synthétique, les vrais swipes étant limités à Appium. Ces résultats ne sont pas les comptes finaux du dernier build. Flashcards reste à 40 rem en attendant le choix utilisateur sur la proposition 51 rem ; aucune amélioration de lisibilité n’est annoncée pour cette proposition non appliquée.

Clôturer la matrice compilée et les contrôles visuels avant toute livraison mobile, conserver le hotfix de passerelle actuel puis faire vérifier l’ergonomie sur un téléphone physique. Aucun déploiement mobile de ces changements n’a encore eu lieu. Les preuves et limites sont tenues dans [MOBILE_VALIDATION.md](MOBILE_VALIDATION.md), sans modifier les historiques phase 2, sauvegarde et connexion ChatGPT ci-dessous.

## 1. Ce que fournit déjà le projet

Le serveur Next.js possède les conversations, les exécutions d’agents et les fichiers pédagogiques. Le navigateur et l’hôte Electron affichent les mêmes projections de ces données. Le moteur utilise Pi ; les agents d’évaluation initiale, d’enseignement et de pratique ont des outils distincts. Voir [`teacher-agent.ts`](../src/agent/teacher-agent.ts), [`tools.ts`](../src/agent/tools.ts) et [`chat-handler.ts`](../src/server/chat-handler.ts).

| Besoin | Existant vérifié dans le code | Limite à conserver à l’esprit |
| --- | --- | --- |
| Objectif d’apprentissage | Une session Teach commence par le sujet de l’apprenant ; le tuteur peut poser des questions de clarification. | Ce n’est pas un catalogue de cours pré-écrits ni un cursus diplômant. |
| Évaluation initiale | Agent prober, questions `probe`/`recall`, raisonnement de l’apprenant et transition `probe_done`. | La confiance déclarée n’est pas une mesure indépendante ; la qualité de l’évaluation dépend du modèle. |
| Parcours de prérequis | `plan_init` valide un graphe Mermaid acyclique et le sauvegarde dans la session. | Les positions « actuelle/visitée/à venir » dérivent des questions rattachées aux nœuds, pas d’un score de maîtrise. |
| Leçons interactives | Outils `quiz`/`explain`, réponses, champs de raisonnement, questions complémentaires et reprise du dialogue. | L’adaptation et la réparation des erreurs de raisonnement sont guidées par les instructions du tuteur, sans garantie de justesse scientifique. |
| Exercices séparés | Sessions Practice, un exercice actif, soumissions, `conclude`, solution engagée avant la réponse, puis exercice suivant. | Une réussite déclarée en pratique n’est pas inscrite comme maîtrise d’une compétence dans le graphe. |
| Exercices de programmation | Plugin intégré `coding-questions` : éditeur, tests réellement exécutés, résultats enregistrés et tentatives répétées en pratique. | Ce plugin est désactivé lors de sa première découverte. Les compilateurs nécessaires doivent déjà être installés ; l’exécution n’est pas isolée par le système d’exploitation. |
| Connaissances persistantes | Propositions, chaînes de raisonnement, provenance et import de notes/PDF. | Le graphe décrit les idées enseignées et leurs liens ; la présence d’une idée ne prouve pas que l’apprenant la retient. |
| Reprise des sessions | Historique natif sur disque, reconnexion au flux, reprise des questions et conservation du contexte utile. | Un seul serveur doit écrire un même profil ; les fichiers JSON/JSONL ne sont pas une base transactionnelle multi-utilisateur. |
| Révision | Pratique à partir du graphe et plugin intégré Flashcards. | Ne pas recréer des cartes de révision avant d’avoir évalué ce plugin. Un suivi transversal des erreurs et de la maîtrise reste un besoin distinct. |
| Supports techniques | Lecture de fichiers/PDF, images, schémas, démonstrations et recherches selon les modèles et services configurés. | Les documents peuvent être transmis aux fournisseurs configurés ; stockage local ne signifie pas traitement hors ligne. |

Sources principales : [`phases.ts`](../src/core/phases.ts), [`plan.ts`](../src/agent/tools/plan.ts), [`contracts/plan.ts`](../src/core/contracts/plan.ts), [`practice.ts`](../src/agent/tools/practice.ts), [`coverage.ts`](../src/core/coverage.ts) et [`turn-service.ts`](../src/server/turn-service.ts).

### Mémoire, plan et preuves d’apprentissage sont trois choses différentes

- Le **plan de session** organise les prérequis et les étapes de la leçon.
- Le **graphe global** extrait des propositions et des raisonnements depuis les explications du tuteur ou des notes importées. Il n’extrait pas simplement les réponses de l’apprenant comme des vérités. Les sessions de pratique ne déclenchent pas l’extraction ordinaire.
- Les **preuves d’apprentissage** sont les réponses, raisonnements, tentatives et résultats de tests présents dans les conversations. Un futur suivi de compétences doit les lire, les relier à des objectifs et distinguer observation et jugement.

L’extraction automatique dépend de son activation et d’un seuil de texte non encore traité. Une courte leçon peut donc être sauvegardée sans apparaître immédiatement dans le graphe. Ce comportement ne justifie pas d’écrire directement dans ses fichiers depuis une extension.

### Stockage à réutiliser

| Données | Emplacement sous `LH_DATA_DIR` |
| --- | --- |
| Conversations, parcours, usage, questions complémentaires et images sauvegardées | `chats/*.json` |
| Tâches et obligations de livraison des résultats | `jobs/*.json` |
| Propositions, chaînes et couverture | `graph/*.jsonl` et métadonnées JSON |
| Réglages et instructions personnalisées | `settings.json`, `prompts/` |
| Données d’une extension intégrée | `core-plugin-data/<id>/` |
| Code et données d’une extension communautaire | `plugins/<id>/{dist,data}/` |

Les secrets sont séparés : `LH_AUTH_FILE` et fichiers de connexion associés. Une extension ne doit ni lire ces secrets ni les dupliquer. Voir [`config.ts`](../config.ts), [`src/store/`](../src/store/) et [l’architecture du stockage](architecture.md#storage-and-notifications).

## 2. Choisir entre fonctionnalités natives, plugin et cœur

| Amélioration | Voie recommandée | Modification du cœur nécessaire ? |
| --- | --- | --- |
| Premier cursus électronique/embarqué | Sessions Teach/Practice, dossiers, supports joints et graphe existants | Non |
| Petits exercices C/C++ et tests unitaires | Activer puis utiliser `coding-questions` avec un compilateur déjà disponible | Non |
| Compilation d’un projet ESP-IDF/PlatformIO choisi | Plugin de laboratoire avec backend et processus bornés | Non pour un projet et un utilisateur de confiance |
| Lancement Wokwi et lecture des sorties série | Outils et rendu de résultats du même plugin | Non ; un exécuteur séparé est recommandé pour l’isolation |
| Historique des tentatives et artefacts de compilation | Conversations natives pour les soumissions ; données propres du plugin pour les artefacts et index | Non |
| Tableau de compétences, prérequis, erreurs et révisions | Plugin lisant `ctx.learning`, avec modèle de données propre et vue dédiée | Non tant que le tableau reste une projection externe au graphe natif |
| Fiches pratiques et révisions de quelques minutes | Phase 2 : source native scellée, checkpoints proposés puis confirmation humaine, fiches versionnées et adaptateur Flashcards | Intégration du cœur et des routes, paquet et interactions navigateur validés hors production ; version déployée contrôlée, transaction confirmée `COMMITTED` |
| Notifications de révision sur téléphone | Phase 2 : calendrier explicite, appareil opt-in, autorité de compte et file durable dans le runtime | Routes et worker de passerelle dédiés ; code présent, aucune permission physique activée par les tests |
| Ajouter des connaissances aux fichiers natifs du graphe par programme | Réutiliser d’abord les voies natives d’enseignement/extraction | Une nouvelle API publique du cœur serait nécessaire pour une écriture directe prise en charge |
| Web responsive, français/anglais, installation sur l’écran d’accueil | Adaptation de l’interface hôte partagée et de ses extensions | Oui, changements ciblés de présentation ; réalisés séparément dans ce fork |
| Accès privé au même compte depuis le téléphone | HTTPS, session authentifiée et routage vers le profil du compte | Couche d’accès livrée ; interface vérifiée en navigateur, sans test sur téléphone physique |
| Comptes indépendants et stockage isolé pour plusieurs apprenants | Passerelle de comptes/sessions et un conteneur/profil par utilisateur, testés en HTTPS | LearnHarness upstream n’est pas multitenant ; la séparation est portée par la passerelle, les processus, volumes et réseaux |
| Fonctionnement pédagogique hors ligne | Serveur de modèles local compatible et vérification des capacités réelles | Le connecteur personnalisé existe ; disponibilité et qualité des modèles restent à vérifier |

Les modifications mobile/multilingues et le déploiement sur `learning.mimtech.fr` sont des travaux distincts de cette roadmap. Leur présence dans la branche ne constitue pas à elle seule une preuve de validation sur un téléphone réel.

## 3. Points d’extension disponibles

L’API publique v1 expose déjà les mécanismes nécessaires à un laboratoire personnel. Ses contrats sont dans [`plugins.ts`](../src/core/plugins.ts), [`plugin-questions.ts`](../src/core/plugin-questions.ts), [`plugin-problems.ts`](../src/core/plugin-problems.ts) et [le guide d’écriture](plugin-authoring.md).

| Mécanisme | Usage envisagé |
| --- | --- |
| `registerInstructions` | Donner au tuteur une démarche de diagnostic adaptée à l’embarqué, sans remplacer ses instructions natives. |
| `registerTools` | Ajouter des opérations comme inspecter un projet, compiler, lancer un scénario ou lire un rapport. |
| `registerQuestionType` + `gradeAnswer` | Ajouter une question de leçon avec éditeur et observations automatiques avant enregistrement de la réponse. |
| `registerProblemType` + `processSubmission` | Exercice pratique avec plusieurs tentatives, résultats de compilation/simulation et conclusion par le praticien natif. |
| `registerView`, actions et composants `ctx.ui` | Afficher l’atelier, les journaux, les tentatives et le suivi de compétences. |
| `ctx.learning` | Lire sessions, réponses, graphe et provenance. Cet accès public est **en lecture seule**. |
| `ctx.dataDirectory` | Conserver les fichiers et index propres à l’extension, avec versions et migrations propres. |
| `ctx.workers` / `createBackgroundTool` | Travail persistant avec résultat validé et livraison dans la session ; respecter annulation, consentement et usage des modèles. |

Les backends sont du code Node de confiance dans le serveur. Ils peuvent utiliser des processus natifs, mais l’API ne leur apporte ni sandbox, ni permission de modifier les données pédagogiques centrales, ni garantie d’exécution unique après une panne. Utiliser le SDK en import de types ; ne pas dépendre des modules privés du cœur.

## 4. Atelier ESP32 et Wokwi

### Première version proposée

Commencer par **un seul projet exemple et une seule cible ESP32**. Le plugin mémoriserait le dossier explicitement choisi, l’environnement de compilation et un scénario déterministe. Il exécuterait cette séquence :

1. Lire les fichiers utiles et vérifier que les chemins restent dans le projet autorisé, y compris après résolution des liens symboliques.
2. Construire une copie de travail ou un répertoire d’artefacts propre à la tentative, sans modifier le code source de l’apprenant.
3. Compiler avec une commande et des arguments structurés, un environnement maîtrisé, des limites de temps et de sortie.
4. Vérifier la présence des artefacts correspondant à cette tentative ; ne jamais simuler un ancien binaire après un échec de compilation.
5. Exécuter un scénario Wokwi connu et récupérer code de sortie, logs série et assertions.
6. Fournir au tuteur les observations et le code soumis. Lui faire expliquer une cause, demander une prédiction et proposer un nouveau test avant de donner une correction complète.
7. Enregistrer les preuves de tentative dans le plugin et laisser les mécanismes natifs gérer la conversation et, lorsque applicable, l’extraction.

Une validation positive des tests démontre les propriétés testées, pas l’absence de tout défaut ni la maîtrise de l’apprenant.

### Dépendances et formats

Wokwi simule le firmware ; il faut d’abord le compiler avec la chaîne ESP-IDF ou PlatformIO. Les fichiers de configuration communs sont `wokwi.toml` et `diagram.json`. La CLI demande une autorisation `WOKWI_CLI_TOKEN` et fournit notamment une durée de simulation, un fichier de sortie série et des critères de réussite/échec. Ne pas supposer que cet accès est inclus dans un abonnement IA : vérifier le compte et les conditions Wokwi avant de l’activer. [Usage officiel de la CLI](https://docs.wokwi.com/wokwi-ci/cli-usage), [installation officielle](https://docs.wokwi.com/wokwi-ci/cli-installation).

Pour **ESP-IDF lancé avec `idf.py`**, utiliser le manifeste `build/flasher_args.json` et l’ELF correspondants au build. Le modèle de carte doit correspondre à la cible choisie. L’extension `idf-wokwi` est une option pour ESP-IDF 6.0 ou supérieur ; ce n’est pas une dépendance actuelle de LearnHarness. [Projets ESP-IDF](https://docs.wokwi.com/vscode/esp-idf), [extension ESP-IDF](https://docs.wokwi.com/wokwi-ci/idf-wokwi-usage).

Pour **PlatformIO**, les sorties se trouvent sous `.pio/build/<environnement>/`. Avec un firmware ESP-IDF construit par PlatformIO, ne pas réutiliser aveuglément le manifeste d’`idf.py` : les noms d’images diffèrent. Une image fusionnée ou un manifeste adapté doit reprendre les offsets et images de ce build. [Projets PlatformIO](https://docs.wokwi.com/vscode/platformio).

Les scénarios YAML peuvent piloter des entrées et vérifier des sorties série ou l’état de broches. Leur contrat est encore annoncé en alpha ; figer une version de CLI et garder un jeu de scénarios de non-régression. [Scénarios d’automatisation](https://docs.wokwi.com/wokwi-ci/automation-scenarios).

### Séparer tutorat et exécution

Le serveur Mimtech peut héberger les leçons et les conversations, mais il ne doit pas donner au code d’exercice accès aux autres applications du serveur. Un futur exécuteur de firmware devrait être un service dédié, avec utilisateur ou conteneur propre, stockage limité, ressources bornées et accès réseau décidé explicitement. Ne pas lui donner le socket Docker du serveur d’application : cela lui accorderait des privilèges très larges.

Le téléphone peut déclencher un exercice hébergé, mais il n’accède pas automatiquement aux fichiers du Mac. Il faudra choisir une méthode explicite pour fournir le projet à l’exécuteur : copie autorisée, dépôt Git sélectionné ou agent local. Cette décision dépasse la simple adaptation responsive. Une simulation ne valide pas non plus les contraintes électriques ou les effets analogiques d’une carte réelle.

## 5. Exercices techniques : partir du plugin existant

[`coding-questions`](../plugins/coding-questions/) écrit la réponse exacte dans `answer.txt` dans un dossier temporaire. Il lance `tests.program` avec `tests.args`, sans shell implicite, et transmet `tests.code` sur l’entrée standard. Le pilote peut compiler du C/C++ et vérifier la réponse. La durée est limitée à 30 secondes ; chaque flux stdout/stderr est limité à 64 Kio. Les outils doivent déjà être disponibles : le plugin n’installe ni compilateur ni bibliothèque. Voir [`contract.ts`](../plugins/coding-questions/src/contract.ts), [`runner.ts`](../plugins/coding-questions/src/runner.ts) et [`backend.ts`](../plugins/coding-questions/src/backend.ts).

Cela couvre déjà les petits exercices : calcul d’une résistance, conversions binaires, masques de bits, machine à états ou tampon circulaire. La pratique accepte des tentatives successives ; les tests sont des observations et le tuteur conserve la responsabilité de la conclusion pédagogique. La solution de référence est engagée lors de l’énoncé, puis révélée au moment prévu par le cycle natif.

Une compilation ESP-IDF complète peut dépasser ces limites et produire plusieurs artefacts. Plutôt que modifier le délai global de ce plugin, créer un outil ou type d’exercice de laboratoire adapté, avec limites explicites et isolation. Conserver les identifiants de tentative, versions de source/outil, résultat de compilation, assertions, journaux et provenance ; ne jamais réexécuter les tests pour afficher une ancienne tentative.

## 6. Fiches, cartes et révisions — état de la phase 2

Le cas initial d’une vraie leçon sans plan retourne une liste de sources `200` avec `nodes: []` ; la capture de checkpoint reste stricte et une ancienne source disparue reste manquante. Les 65 tests ciblés de cette régression passent.

Le cycle demandé est **chapitre → checkpoint avec preuves → fiche → cartes FSRS → séance courte → retour sur les erreurs → exercice concret**. La phase 2 implémente les mécanismes de ce cycle, sans fabriquer de chapitre dans une session qui n’en possède pas et sans assimiler une fiche, une carte ou une réponse à une compétence maîtrisée. Le contrat détaillé est dans [STUDY_CONTRACT.md](STUDY_CONTRACT.md) et le bilan intégré dans [STUDY_VALIDATION.md](STUDY_VALIDATION.md).

### Source réelle et checkpoint proposé

Un checkpoint référence un nœud existant du plan et des messages/réponses natifs effectivement sauvegardés. Les preuves ont des identifiants, occurrences et digests de contenu stables. Questions non répondues, placeholders, annulations et solutions engagées non révélées ne sont pas utilisés comme preuves de réponse. Une réponse libre ou un résultat de plugin reste **non évalué** lorsqu’aucune évaluation universelle ne peut être déduite de son contrat.

Le tuteur peut émettre un intent explicite, acquitté et sauvegardé dans le même batch. Le coordinateur crée une proposition, pas une validation. Un simple `turn-settled`, le passage d’une étape ou une réponse incorrecte ne confirment jamais une maîtrise. **La politique validée par l’utilisateur exige une confirmation humaine séparée : l’IA propose la fin d’étape, l’humain valide, puis la fiche est générée automatiquement.** Aucune clôture autonome par l’IA n’est autorisée.

### Fiches versionnées et génération contrôlée

La fiche possède une identité stable pour la session et le nœud, puis des versions liées au checkpoint et à ses preuves : objectif, idée essentielle, méthode, exemple résolu, pièges, question de rappel et exercice de transfert. Les textes personnels, titres, formules et codes restent littéraux pendant une bascule de langue. Les révisions optimistes empêchent une édition ou un résultat tardif d’écraser un travail concurrent. L’archivage est réversible.

La génération manuelle utilise le modèle **Économique** configuré par le compte. Le mode automatique est **désactivé par défaut pour les autres comptes**. L’option `automaticGeneration=true` est appliquée pour `owner`, puis relue via l’API après écriture avec contrôle de révision. Une confirmation humaine de checkpoint déclenchera ensuite la fiche, sous réserve d’un modèle disponible et du consentement natif d’utilisation en arrière-plan du fournisseur. Activer ce réglage ne connecte pas un compte IA et ne donne pas ce consentement à sa place.

L’admission est persistante et bornée à **dix travaux en attente et un actif**. Un identifiant rejoué retrouve son reçu sans deuxième appel. Au redémarrage, une génération interrompue reste explicite et n’est pas rejouée automatiquement. Une reprise ou régénération exige une action et une nouvelle identité ; remplacer une édition manuelle nécessite une autorisation explicite supplémentaire. Les vérifications de source sont répétées avant application.

Les tests synthétiques de phase 2 n’ont connecté aucun fournisseur ni appelé de modèle réel. La connexion personnelle ChatGPT a depuis été confirmée : disponible, compte connecté, usage du plan activé et aucune erreur de connexion/catalogue ; le relais temporaire est fermé. Aucun appel IA n’a été lancé par le responsable. Le modèle choisi et la qualité d’une vraie réponse ou fiche restent à vérifier.

### Cartes et FSRS existants

Flashcards fournit déjà le rappel actif et **FSRS-6**, avec les choix Again / Hard / Good / Easy. La phase 2 importe explicitement les propositions de cartes de la fiche via un adaptateur idempotent et ses reçus. Elle ne crée pas de second ordonnanceur, ne remet pas à zéro les historiques/échéances existants et n’écrit pas de maîtrise dans le graphe.

Le réglage natif admet par défaut 20 nouvelles propositions par paquet et par jour ; les révisions dues suivent leurs échéances. La planification reste portée par les propositions, y compris lorsqu’elles ont plusieurs cartes ou appartiennent à plusieurs paquets. Une erreur enregistrée peut servir de preuve pour une explication ou un exercice ; elle n’autorise pas automatiquement un appel de modèle, une simulation ou une modification de code.

### Séances de 3 / 5 / 10 minutes

La page `/review` propose une durée de **temps actif** et réutilise la file native Flashcards. Un bail d’activité serveur de 15 secondes empêche de compter tout le temps passé loin d’un onglet devenu muet. Pause, reprise, expiration du budget et redémarrage ne soumettent aucune note automatiquement.

La réponse doit être révélée avant notation. Un acquittement perdu conserve une notation en attente et sa même identité jusqu’à réconciliation ; passer à la carte suivante ou renvoyer une autre note comme si rien ne s’était passé est refusé. Une interruption ne provoque pas de pénalité ajoutée par le mode court ; le délai réel depuis la dernière révision continue naturellement d’appartenir à FSRS.

Réviser des cartes enregistrées ne consomme aucun appel de modèle. La version web nécessite néanmoins son serveur : ni cache pédagogique hors ligne ni export des fiches n’a été ajouté. Un export sélectionné et privé pourrait être étudié séparément.

La pratique du rappel et l’espacement s’appuient sur des travaux de mémoire ; les durées 3 / 5 / 10 minutes sont des choix d’usage, pas une durée universelle scientifiquement optimale pour l’embarqué. [Roediger & Karpicke, 2006](https://pubmed.ncbi.nlm.nih.gov/16507066/), [Cepeda et al., 2006](https://pubmed.ncbi.nlm.nih.gov/16719566/).

### Suivi de compétences : toujours une évolution distincte

Les états étudié, réussi avec aide, réussi seul et à réviser restent une proposition de modèle de progression à valider. Chaque jugement devra garder ses preuves, sa date, sa difficulté et l’aide reçue. La présence d’une notion dans le graphe, d’une fiche générée ou d’une bonne auto-évaluation de carte n’est pas une preuve de compétence générale.

Les données sont propres au compte et à son runtime. Aucune erreur, révision ou recommandation d’un apprenant ne doit modifier celles d’un autre par un index global mal filtré. Un tableau de progression peut lire `ctx.learning` et conserver ses propres données ; il ne doit pas écrire directement dans les fichiers centraux du graphe.

## 7. Mobile, accès privé et rappels de révision

La phase 1 fournit la même interface web responsive en français/anglais et la PWA installable ; elle n’expose pas les chemins de fichiers du Mac au téléphone. Chaque compte garde son origine et son runtime. `users.json` est privé, administré manuellement avec des hashes scrypt, sans inscription publique ; la passerelle choisit la destination selon la session validée. Les connexions IA, cours, graphe, cartes et réglages restent séparés. Voir [MULTIUSER_DESIGN.md](MULTIUSER_DESIGN.md) et [DEPLOYMENT.md](DEPLOYMENT.md).

L’**identité du compte et son origine sont immuables** : ne pas recycler un ancien sous-domaine pour une autre personne. Les nouveaux services conservent cette frontière et ne choisissent jamais un compte, chemin de profil ou upstream depuis un identifiant fourni par le client. Le fichier de bail monté en lecture seule n’autorise qu’un compte précis, pas une classe de runtimes.

### Push implémenté, activation personnelle distincte

La phase 2 inclut un calendrier persistant, des souscriptions par appareil et un service d’envoi dans le runtime supervisé. Il fonctionne quand l’onglet est fermé, tant que le serveur est actif. `ctx.workers` ne devient pas un ordonnanceur de rappels et aucun modèle n’est invoqué pour notifier.

L’opt-in comporte deux étapes : **enregistrer un calendrier explicitement choisi**, puis **activer les rappels sur chaque appareil** par un geste déclenchant la permission du navigateur. Le calendrier commence désactivé et sans heure implicite. Jours, fuseau `Europe/Paris` ou autre zone valide, heures calmes et report sont pris en compte. Seules les propositions déjà dues déclenchent un rappel ; les cartes nouvelles ne suffisent pas.

Avant chaque envoi, une **autorité de compte fraîche de trente secondes maximum** est exigée. Le service revalide échéances, accord, appareil et fenêtre ; une suspension, expiration ou modification d’autorité ferme l’admission. Les souscriptions et clés VAPID sont privées et liées au compte. La destination push doit appartenir aux opérateurs HTTPS autorisés et ne peut servir à joindre le réseau privé.

La passerelle sert le seul script de confiance `/learning-sw.js`, indépendamment des runtimes. Le worker n’intercepte pas `fetch` et ne met en cache aucune donnée privée. Au login/handoff, la purge `Clear-Site-Data: "cache"` garde la souscription ; la déconnexion explicite purge cache **et** stockage. Un ancien worker ne peut pas outrepasser l’autorité serveur du compte.

Le transport applique une durée de vie de **deux heures maximum** et des tentatives bornées. Une acceptation incertaine n’autorise pas un renvoi aveugle. Un message déjà expédié peut encore arriver après une révision faite ailleurs ; aucune garantie de retrait ou de livraison à la seconde n’est donnée. Le texte générique ne montre pas de cours ou erreur personnelle sur l’écran verrouillé. Le clic ouvre le chemin fixe `/review` sur la même origine, repasse par la connexion si nécessaire et recharge les éléments dus. Acceptation du service push, affichage et révision sont trois événements différents.

La connexion dans Chrome en HTTPS de production est vérifiée : portail central → handoff → origine personnelle, puis présence de l’espace et du cours, sans publier leurs identifiants ou titres. Le correctif poussé `4edda33e` remplace la politique HTML `no-referrer` qui amenait Chrome à envoyer `Origin: null` par `strict-origin`, dans la passerelle et les deux configurations Nginx. La passerelle alignée est active (image `17a050580426`, révision `4edda33e`) ; les réponses publiques du portail et de l’origine personnelle présentent `strict-origin` aux deux niveaux Nginx/passerelle. Le backend, l’image applicative et le marqueur de livraison phase 2 restent inchangés. Cette correction conserve les contrôles d’origine, elle n’autorise pas les requêtes d’origine nulle.

Une nouvelle fixture Chrome authentifiée valide séparément le contrat de purge : après login direct, `Clear-Site-Data: "cache"` conserve un worker enregistré (un enregistrement, permission `default`) ; après logout, `"cache", "storage"` laisse zéro worker et l’API retourne `401`. L’ancienne limite du harnais `403` est donc levée pour ce scénario synthétique. Le handoff intersite de la fixture `.localhost` reste volontairement refusé ; le handoff réel est validé en HTTPS de production. Ces essais ne créent ni souscription ni notification réelle. Les 45 tests ciblés de la passerelle et les 33 tests multiutilisateur/Study Push reproduits par le responsable passent, avec typecheck/lint sans erreur et un avertissement préexistant.

Les conditions iOS/Android, le comportement de connexion et les limites de livraison sont dans [PWA.md](PWA.md). Les tests actuels sont synthétiques ; installation, clavier et notifications sur les téléphones physiques doivent être vérifiés par l’utilisateur après déploiement de la phase 2.

### Critères d’acceptation et état de livraison

| Capacité | État du code | Critère à conserver lors de l’intégration |
| --- | --- | --- |
| Source et checkpoint | Implémentés, contrats et tests ciblés | Preuves natives traçables, aucune solution anticipée, proposition distincte de confirmation humaine, pas de maîtrise inventée. |
| Fiche et génération | Implémentées, validation ciblée | Révisions/digests contrôlés, opt-in et consentement natif, file 10 + 1, reprises explicites, aucun écrasement manuel. |
| Cartes | Adaptateur implémenté | Import idempotent et reçu stable ; historiques/échéances FSRS conservés. |
| Séance courte | Implémentée, validation ciblée | Temps actif borné, aucune note automatique, attente d’un reçu incertain avant nouvelle carte. |
| Rappel | Service/transport/worker implémentés | Deux opt-ins, dû seulement, autorité fraîche, aucune donnée privée dans le worker/payload, désabonnement et isolation. |
| Sauvegarde | Archive créée/restaurée et SHA distant conformes ; raccord installé, dry-run réussi | Vérifier le premier run nocturne avec ce raccord, sans chiffrement supplémentaire, timer dédié ou copie Mac. Les outils GPG/Mac sont des alternatives non activées. |
| Qualité globale phase 2 | Code, paquet et contrôles HTTP du déploiement validés ; transaction confirmée `COMMITTED` | Suite après correctif du chat sans plan, avant correctif Chrome : 5 956 tests Node, 5 954 réussis, deux ignorés, aucun échec ni annulation ; version déployée contrôlée. TypeScript propre, lint sans erreur avec un avertissement préexistant, audit UI strict sans blocage. Next/assemblage passants, 63 NFT sans chemin privé ni extérieur, smoke intégré passant deux fois. Contrôle navigateur CRUD/révision passant sur fixture compilée, sans erreur JavaScript ni débordement à 390/768/1 280 px, cibles contrôlées de 44 px ; contrôles de livraison indépendants réussis, transaction confirmée `COMMITTED`. |
| Revue indépendante | 127 tests et deux sondes | Aucun P1/P2 dans le périmètre revu ; cela ne remplace pas le contrôle du paquet et du déploiement. |
| IA et appareils réels | ChatGPT connecté ; réponse et appareils non validés | Fournisseur disponible, compte connecté et plan activé sans erreur ; modèle choisi non présumé, vraie réponse du tuteur, notification et installation sur téléphone restant à tester. |

Le bilan opérationnel courant compte **133 tests réussis**, reproduits par le responsable d’intégration, couvrant sauvegarde/restauration, admission, timer, passerelle, préparation et récupération Mac, export exact du SHA source et transaction de retour arrière. Les responsables ont exercé Mac/Linux, avec GPG/zstd réels et restauration de fixtures pour le moteur. **La décision retenue est le mécanisme global déjà présent sur le serveur, sans chiffrement supplémentaire.** Une sauvegarde globale LearnHarness a été créée et sa restauration validée. L’archive est présente à distance (environ 9,668 Go). La relecture indépendante complète des 9 668 362 331 octets distants et la comparaison SHA réussissent. **Le raccord au mécanisme global est installé (sortie 0), avec dry-run de production réussi, sans arrêt de service ni création de données. Le premier run nocturne avec ce raccord reste à vérifier.** Aucun nouveau backup complet n’a été relancé après cette installation ni après la connexion ChatGPT ; l’archive créée/restaurée et vérifiée à distance précède cette connexion. Aucune configuration d’une autre application n’est reproduite ici. Aucun ajout de clé, minuterie dédiée ou copie Mac n’est prévu. Le moteur GPG/Mac et l’ancienne proposition sept quotidiennes/quatre hebdomadaires restent des alternatives non activées, pas la politique retenue ; voir [BACKUP_ENGINE.md](BACKUP_ENGINE.md) et [BACKUP_RESTORE.md](BACKUP_RESTORE.md). Restaurer une fixture ne prouve pas qu’une sauvegarde de production existe. Le raccordement au mécanisme global (23 tests du hook, 18 tests de contrôle d’espace) est installé ; **son premier run nocturne reste à vérifier** ; voir [GLOBAL_BACKUP.md](GLOBAL_BACKUP.md) et [GLOBAL_BACKUP_AUDIT.md](GLOBAL_BACKUP_AUDIT.md). Ces tests ne prouvent pas l’activation récurrente du hook ; la preuve de création/restauration réelle est distincte.

Le raccord est additif (hook de base de données existant puis LearnHarness) et son estimateur tar est corrigé. Seuls `BEFORE_HOOK` et les exclusions exactes du live changent ; les paramètres humains existants, notamment `KEEP_LOCAL`, cron, destination, rétention et seuils sont conservés, sans valeurs publiées. Le projet serveur représente environ 300 Mio hors images Docker et archive globale.

## Entretien de l’espace de build

Le changement source poussé `6d3f2d23` ajoute l’outillage de stockage de build. Les 27 tests du helper et 16 tests du workflow reproduits par le responsable passent ; la revue indépendante ne relève aucun P1/P2 dans son périmètre. L’outil n’a supprimé aucune version d’image. Les 19 Go récupérés précédemment ne sont pas attribués à une exécution de cet outil. Voir [BUILD_WORKFLOW.md](BUILD_WORKFLOW.md) pour ses contrats et limites.

## 8. Risques et validations avant chaque extension

| Risque | Réponse d’architecture / validation attendue |
| --- | --- |
| Code ou scripts de build exécutés avec les privilèges du serveur | Exécuteur séparé, projet autorisé, commandes structurées, environnement minimal, absence de secrets d’application, limites de ressources et test d’annulation des descendants. |
| Dépense involontaire IA ou Wokwi | Choix explicite du fournisseur, aucun repli API, consentement des tâches automatiques, quota et usage non tarifé affichés honnêtement. |
| Mauvais diagnostic du tuteur | Montrer l’observation reproductible, distinguer hypothèse et preuve, tests contradictoires et revue technique sur un petit ensemble de cas. |
| Tests trop faibles ou écrits pour confirmer une réponse | Cas positifs/négatifs et limites, erreurs intentionnelles connues, réussite indépendante du texte du modèle. |
| Ancien firmware simulé après un build raté | Dossier par tentative, identité/hash des sources et artefacts, refus de simulation sans build valide correspondant. |
| Reprise après panne produisant un effet deux fois | Identifiants de requête/tentative, enregistrement avant livraison, opérations idempotentes ; ne pas promettre une exécution unique d’outils arbitraires. |
| Fuite de secrets, journaux ou code privé | Séparer auth/données/artefacts, permissions restrictives, journaux bornés et expurgés, pas de secrets dans Git ni de token Wokwi envoyé au modèle. |
| Divergence avec upstream | Plugin autonome pour les nouvelles capacités, petites modifications du cœur isolées, contrats publics et SDK de la version cible, tests de chargement/désactivation/reprise. |
| Progression trompeuse | Attacher chaque jugement à ses preuves ; distinguer étudié, réussite observée, rétention vérifiée et confiance déclarée. |
| Fuite entre comptes ou consommation du modèle d’un autre apprenant | Tests A/B couvrant API, SSE, cartes/FSRS, volumes, réseau des runtimes, brouillons et credentials ; identité de compte obligatoire pour les futures tâches de génération et notifications. |

## 9. Ordre de livraison et prochaines extensions

1. **Conserver le code et les preuves figés sans connecter l’IA** : contrats, services, suite globale, paquet et interactions navigateur passent hors production. Le navigateur a exercé édition/versions, archivage/restauration, cartes associées, révision de trois minutes avec pause/reprise et notation, historique, recherche, paramètres et FR → EN → FR sans modifier les données. Le login direct d’une fixture Chrome confirme la conservation du worker avec purge de cache seule ; le logout purge cache et stockage, supprime le worker et laisse l’API en `401`, sans permission de notification accordée. Le portail central et le handoff vers l’origine personnelle sont aussi vérifiés dans Chrome en HTTPS de production.
2. **Conserver les preuves de la livraison confirmée** : la transaction est `COMMITTED` ; la version déployée passe les contrôles indépendants, quatre API Study, vraie leçon vide, redémarrage ciblé avec persistance et refus des mutations invalides/croisées. Les six fichiers contrôlés des autres profils restent inchangés. Conserver aussi les preuves de suite globale, build/assemblage, 63 traces sans données privées, smokes compilés et contrôle navigateur. Les outils d’export exact du SHA source et de retour arrière transactionnel sont figés et testés ; suivre [SOURCE_EXPORT.md](SOURCE_EXPORT.md) et [PHASE2_RELEASE.md](PHASE2_RELEASE.md) pour les prochaines livraisons contrôlées, sans modifier la source entre validation et activation. Leur validation ne constitue pas un retour arrière réel de production.
3. **Appliquer les décisions validées** : IA proposant la fin d’étape, confirmation humaine obligatoire puis fiche automatique pour `owner`, dont le réglage est appliqué et relu. Vérifier le premier run nocturne du raccord global installé, dont le dry-run est réussi et dont une archive antérieure à la connexion ChatGPT est restaurée et conforme au SHA distant, sans ajouter chiffrement, timer dédié ni copie Mac. L’activation du réglage owner ne prouve ni génération IA réelle ni exécution récurrente du hook de sauvegarde.
4. **Vérifier une vraie réponse après connexion personnelle** : ChatGPT est connecté et l’usage du plan activé sans erreur ; choisir ses modèles et consentements, puis tester une vraie courte leçon et une fiche. Aucun modèle commun au propriétaire et aux autres comptes.
5. **Vérifier sur téléphone** : installation, connexion et notifications facultatives réelles, avec refus/révocation, application fermée et retour de connexion.
6. **Utiliser le natif** pour le parcours puis un petit exercice C/C++ testé ; ne pas créer un second moteur d’exercice.
7. **Développer un prototype ESP32 limité** : une cible/projet, compilation isolée, scénario série déterministe, annulation et absence d’ancien binaire après échec.
8. **Étendre les compétences et les exercices concrets** à partir des preuves recueillies, puis approfondir PCB et matériel réel sans confondre simulation et validation électrique.

Cette séquence préserve les cycles et formats natifs, les échéances FSRS et les frontières de comptes. Les capacités restantes de laboratoire et de suivi sont des travaux futurs distincts du code de révision de phase 2.
