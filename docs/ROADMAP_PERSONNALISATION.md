# Personnaliser LearnHarness sans alourdir le fork

Audit du 29 novembre 2026, à partir de LearnHarness 0.7.0 et du commit upstream `2112f61f`. Les références ci-dessous pointent vers le code et les contrats courants ; les documents de `docs/archive/` ne sont pas des spécifications d’implémentation.

Cette feuille de route prépare les extensions. Elle ne signifie pas que Wokwi, les outils ESP32, un système de maîtrise des compétences ou une application mobile native ont été installés. Les résultats effectifs de lancement et de tests sont consignés dans [LOCAL_SETUP.md](LOCAL_SETUP.md). Le premier programme est prêt dans [PARCOURS_EMBARQUE.md](PARCOURS_EMBARQUE.md).

**Hébergement livré pendant la mission :** des comptes privés administrés manuellement, avec une passerelle de sessions et une instance/conteneur LearnHarness par utilisateur. Chaque compte possède ses cours, graphe, cartes/échéances FSRS, réglages, credentials et modèles IA. Les contrôles automatisés et les tests HTTPS réels de deux comptes synthétiques ont vérifié les refus d’accès croisés ; les cours et extensions persistent après redémarrage. Voir [MULTIUSER_DESIGN.md](MULTIUSER_DESIGN.md) et les preuves de livraison dans [DEPLOYMENT.md](DEPLOYMENT.md).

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
| Fiches pratiques par chapitre et révisions de quelques minutes | Réutiliser Flashcards, ajouter synthèses et liaison explicite aux chapitres/checkpoints dans un plugin | Pas pour une première version déclenchée par l’utilisateur ; un signal pédagogique natif fiable pourrait nécessiter une extension publique du cœur |
| Notifications de révision sur téléphone | Permission navigateur facultative, Web Push et planification persistante côté serveur | Oui pour les points d’intégration web/push ; un plugin seul avec des tâches temporaires ne fournit pas un planificateur durable |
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

## 6. Compétences et révisions

Un plugin de progression peut commencer sans changer le cœur : lire les sessions via `ctx.learning`, relier leurs questions/exercices aux objectifs du programme et conserver ses propres observations. Un graphe de prérequis peut servir à choisir le prochain sujet, sans transformer les propositions du graphe natif en notes de l’apprenant.

Avec les comptes séparés retenus pour ce déploiement, cette progression appartient à l’utilisateur du runtime. Les preuves, erreurs, recommandations et révisions d’un apprenant ne doivent jamais alimenter celles d’un autre par un index global non filtré. Toute fonction administrative ou de partage de progression serait un besoin distinct à définir explicitement ; elle n’est pas implicite dans la création des comptes.

Les états suivants sont une **proposition à valider avant développement** : étudié, réussi avec aide, réussi seul, à réviser. Conserver pour chaque état les preuves qui le justifient, la date, la difficulté, l’aide reçue et le délai depuis la dernière tentative. Un échec de compilation, une erreur de raisonnement et une réponse incorrecte sont des observations différentes. Éviter un pourcentage de maîtrise qui masquerait ces différences.

Réutiliser d’abord Flashcards pour la répétition de faits et la pratique native pour le transfert à des problèmes nouveaux. Le plugin de progression pourrait recommander une révision, expliquer sa raison et laisser l’utilisateur ouvrir l’exercice ; ne pas lancer automatiquement des modèles ou des simulations sans consentement.

### Fiches pratiques et révisions courtes : besoin discuté, pas encore développé

L’utilisateur souhaite retrouver, après chaque chapitre ou étape significative, une fiche exploitable et pouvoir réviser efficacement en quelques minutes. Il faut distinguer **fiche de synthèse**, **carte de rappel** et **preuve de compétence** : elles remplissent des fonctions différentes.

Flashcards fournit déjà le rappel actif et un ordonnanceur **FSRS-6**. L’apprenant essaie de retrouver la réponse, la révèle, puis choisit Again / Hard / Good / Easy. La révision ne fait pas d’appel de modèle ; la version web a néanmoins besoin du serveur et ne bénéficie pas actuellement d’un cache hors ligne. Par défaut, l’admission de nouvelles propositions est limitée à 20 par paquet et par jour ; les révisions arrivées à échéance ne sont pas plafonnées de la même façon. La planification est portée par les propositions, même lorsqu’elles ont plusieurs cartes ou appartiennent à plusieurs paquets. Voir [`scheduler.cjs`](../plugins/flashcards/src/scheduler.cjs), [`review.js`](../plugins/flashcards/src/review.js) et [le guide Flashcards](../plugins/flashcards/README.md).

La génération existante est initiée par l’utilisateur depuis le graphe ou un document. Elle prépare un aperçu de la sélection et de la taille estimée, demande confirmation, puis utilise le modèle économique configuré ou une sélection propre au plugin. Elle peut donc consommer le quota ou la facturation de la connexion choisie. Il n’existe pas encore de déclenchement automatique à la fin d’un chapitre, de fiche structurée « méthode/exemple/erreurs/exercice », ni de mode de séance chronométrée de 3 à 5 minutes. Les temporisations de la file de révision existante servent aux échéances d’apprentissage, pas à ce budget de séance. Voir [`backend.cjs`](../plugins/flashcards/src/backend.cjs) et [`main.js`](../plugins/flashcards/src/main.js).

Une première version pourrait ajouter les éléments suivants, après validation du format avec l’utilisateur :

| Élément | Contenu et comportement proposés |
| --- | --- |
| Fiche pratique | Objectif, idée essentielle, méthode, exemple résolu, erreur typique, question de rappel et petit exercice de transfert ; liens vers les explications et tentatives sources. |
| Liaison au parcours | Identité stable du chapitre ou du checkpoint, version des sources et date ; un nœud de plan ne vaut pas automatiquement « chapitre terminé ». |
| Cartes associées | Cartes atomiques utiles réutilisant les mécanismes de Flashcards, sans second ordonnanceur ni réinitialisation des échéances existantes. |
| Séance courte | Choix 3 / 5 / 10 minutes ; priorité aux éléments dus et aux erreurs à revoir, puis admission limitée de nouveauté. Le budget termine la sélection de nouveaux éléments et propose une pause sûre. |
| Interruption/reprise | Conserver la position et les réponses acceptées ; ne pas transformer une interruption en échec ni soumettre une note automatiquement à l’expiration du temps. Reprendre sans pénalité ajoutée par le mode court. |

Le premier déclencheur devrait être une action explicite **Créer la fiche de cette étape**. Pour une génération automatique ultérieure, définir ce qu’est un checkpoint réellement validé : fin de l’activité attendue, preuves disponibles, identité et version stables. `turn-settled` indique seulement la fin de persistance d’un tour et ne prouve ni réussite, ni fin de chapitre, ni fin d’extraction. L’utiliser seul générerait des fiches trop tôt ou en double.

Une automatisation devra être activable explicitement, respecter le consentement d’utilisation des modèles en arrière-plan, annoncer le modèle choisi et éviter les doublons par une identité de checkpoint/version. Une panne ou une annulation doit laisser un état consultable et une reprise explicite. Un résultat généré reste à examiner ; l’extension ne doit pas présenter la fiche comme la preuve que la compétence est acquise.

La préférence pour des questions de rappel et des révisions espacées s’appuie sur des travaux de mémoire : Roediger et Karpicke observent un bénéfice différé des tests de rappel par rapport à la simple relecture, et la synthèse de Cepeda et ses collègues montre que l’efficacité de l’espacement dépend aussi du délai de rétention visé. Ces résultats motivent la démarche ; ils n’établissent pas une durée universelle optimale de 3, 5 ou 10 minutes pour apprendre l’embarqué. Ces durées sont des choix d’usage à tester. [Rappel actif — Roediger & Karpicke, 2006](https://pubmed.ncbi.nlm.nih.gov/16507066/), [pratique distribuée — Cepeda et al., 2006](https://pubmed.ncbi.nlm.nih.gov/16719566/).

### Évolution vers un système complet de révision

L’ambition discutée est un parcours continu : **chapitre → checkpoint pédagogique → fiche pratique → cartes Flashcards/FSRS → séance courte → retour sur les erreurs → exercice concret**. Ce chantier vient après la mise en service et la validation des capacités existantes. Les propositions ci-dessous ne sont pas des fonctions déjà livrées.

Le chapitre organise plusieurs leçons. Le checkpoint désigne une activité évaluée avec ses preuves, pas simplement le dernier message d’une session. La fiche explique la méthode et les pièges ; les cartes entraînent le rappel ; un exercice différent vérifie le transfert. Les liens doivent permettre de remonter d’une carte ou d’une erreur à l’explication, à la tentative et à l’objectif concerné, sans modifier l’historique original.

Les trois axes complémentaires — atelier technique, suivi des compétences, fiches/révisions — doivent rester séparables tout en partageant ces références. Une carte due peut ouvrir une séance de rappel sans lancer le compilateur. Une difficulté récurrente peut proposer une leçon ou un exercice ; elle ne doit pas automatiquement déclencher un modèle, une simulation ou une modification de code.

| Étape | Périmètre proposé | Critères d’acceptation mesurables |
| --- | --- | --- |
| MVP : fiche et provenance | Création explicite depuis un checkpoint choisi ; fiche versionnée avec méthode, exemple, piège et exercice ; cartes utilisant Flashcards existant. | Chaque fiche et carte retrouve sa source ; une même requête rejouée ne crée pas de doublon ; une génération interrompue ne marque pas le checkpoint comme maîtrisé ; les échéances FSRS existantes sont conservées. |
| MVP : révision 3 / 5 / 10 minutes | Sélection prioritaire des éléments dus, lien vers les erreurs et pause entre deux réponses. | Le temps écoulé n’attribue jamais de note ; une réponse acceptée n’est enregistrée qu’une fois ; arrêt/rechargement permet de reprendre la séance ; aucun appel de modèle n’est requis pour réviser des cartes déjà générées. |
| Évolution : adaptation | Proposer un rappel, une explication ou un exercice selon des erreurs et des réussites observées. | Chaque recommandation affiche sa raison et ses preuves ; une réussite avec aide reste distinguée d’une réussite autonome ; rejeter une recommandation ne modifie pas artificiellement la maîtrise. |
| Évolution : génération automatique | Déclencheur de checkpoint défini et automatisation explicitement activée. | Tests positifs/négatifs du déclencheur ; un simple `turn-settled` ne suffit pas ; déduplication checkpoint/version ; retrait du consentement bloque les nouveaux appels de modèle ; aucun repli vers une API payante. |
| Évolution : notifications mobiles | Créneaux, heures calmes, fréquence maximale, report et lien vers une révision du compte connecté. | Permission facultative ; pas d’envoi sans consentement ; tests de fuseau/changement d’heure ; aucun nouvel envoi si la révision est déjà faite lors du contrôle préalable ; désabonnement effectif, isolation par compte et lien protégé par l’authentification. |

Les séances de quelques minutes limitent l’engagement demandé, sans imposer de vitesse de réponse. À l’expiration du budget, terminer ou mettre en pause l’élément en cours avant de proposer la sortie. La reprise doit conserver le brouillon et la position quand le contrat de l’exercice le permet. Le délai réel depuis la dernière révision peut naturellement modifier l’échéance FSRS ; l’interruption d’une séance ne doit pas ajouter une pénalité distincte.

L’absence d’appel de modèle lors d’une révision évite une consommation IA supplémentaire pour cette action. Elle ne signifie pas que l’hébergement, le réseau ou la génération initiale n’ont aucun coût. Un export des fiches pour lecture hors ligne pourrait être étudié plus tard, avec choix explicite des données exportées ; il ne fait pas partie de la PWA actuelle.

## 7. Mobile, langues et accès privé

La même interface web peut consulter le profil d’un compte depuis plusieurs appareils. La version Electron ajoute des capacités locales, notamment les chemins de fichiers du Mac, qui ne deviennent pas disponibles sur le téléphone. La traduction de l’interface doit rester indépendante de la langue des leçons, des réponses et du code. Les clés d’interface ne doivent jamais être des identifiants métier ou des valeurs persistées traduites.

L’application web upstream n’a pas, nativement, de comptes utilisateurs isolés. `LH_ALLOWED_HOSTS` et les contrôles d’origine protègent certaines requêtes ; ils ne remplacent pas une connexion utilisateur. Dans une instance LearnHarness, les navigateurs qui y accèdent utilisent le même profil et ses connexions IA. Un seul processus doit posséder les fichiers de ce profil.

Pour le fork hébergé, l’utilisateur a validé une **passerelle d’authentification et une instance distincte par compte**, afin de conserver le moteur natif tout en séparant les données. Les comptes sont gérés manuellement dans un fichier serveur `users.json`, ignoré par Git, avec `username` et `passwordHash` dérivé par scrypt ; aucune inscription publique n’est prévue. La passerelle valide la session puis choisit l’instance enregistrée pour cet utilisateur. Une valeur de compte, de chemin ou d’upstream envoyée par le client ne peut pas devenir une autorisation de routage.

Chaque instance reçoit uniquement son propre volume pédagogique, sa configuration et ses fichiers de credentials. Cours, conversations, graphe, cartes, historique FSRS, états des plugins, réglages et sélection des modèles restent privés à ce compte. Le nouveau compte commence sans copie du profil ou des secrets du propriétaire. Les détails de réseau, cookies, persistance de session et accès OAuth distant sont suivis dans [MULTIUSER_DESIGN.md](MULTIUSER_DESIGN.md). Les contrôles livrés couvrent les flux SSE et leur révocation, les brouillons du navigateur, les volumes séparés et les refus d’accès à un autre runtime ; leurs preuves et limites figurent dans [DEPLOYMENT.md](DEPLOYMENT.md) et [SECURITY_LOCAL_AUDIT.md](SECURITY_LOCAL_AUDIT.md).

La décision finale prévoit aussi une **connexion IA propre à chaque utilisateur**. Il n’y a pas de fournisseur ou d’abonnement IA commun implicitement offert aux autres comptes. Chacun connecte un accès autorisé et ses emplacements de modèles, avec ses quotas et ses consentements. La passerelle et les plugins ne doivent ni extraire les tokens d’une autre application ni utiliser l’abonnement ChatGPT/Claude du propriétaire pour les requêtes d’un autre apprenant. Cette séparation s’applique également à la génération automatique future des fiches.

L’installation sur l’écran d’accueil est une amélioration du navigateur, pas une application iOS/Android native. Elle ne doit pas mettre les conversations, secrets ou réponses d’API dans un cache public ou persistant hors de leur politique de stockage. Les vérifications sur téléphone réel, clavier virtuel, rotation, zoom, réseau interrompu et authentification restent distinctes des tests à largeur réduite sur le Mac.

Le code actuel contient une préférence **Accès aux fichiers → limiter aux dossiers listés**, transmise aux outils par [`src/server/file-access.ts`](../src/server/file-access.ts) et appliquée par [`src/agent/tools/file-access.ts`](../src/agent/tools/file-access.ts). Certains paragraphes de l’ancienne documentation indiquent encore qu’il n’y a pas de liste de dossiers : ils ne décrivent pas ce code. Cette restriction des outils de lecture ne confine pas un backend de plugin ou un processus de compilation.

### Notifications de révision : architecture future

Le manifeste installable ne fournit pas de notifications à lui seul. Un vrai rappel Web Push nécessitera une permission du navigateur demandée après une action volontaire, un service worker recevant les messages, des abonnements par appareil et un service d’envoi côté serveur. Le service worker push n’a pas besoin d’ajouter un cache des conversations ou des API privées. Les contraintes iOS/Android et les liens officiels sont détaillés dans [PWA.md](PWA.md).

Sur iPhone/iPad, le support décrit par WebKit concerne les applications ajoutées à l’écran d’accueil à partir d’iOS/iPadOS 16.4, avec une demande de permission issue d’une interaction directe. Les réglages du système et de concentration restent prioritaires. Sur les autres plateformes, vérifier le navigateur réellement utilisé plutôt que déduire le support du seul nom Android. La souscription demande un contexte sécurisé et associe l’application à un service worker. [WebKit : Web Push sur iOS/iPadOS](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/), [MDN : Push API](https://developer.mozilla.org/en-US/docs/Web/API/Push_API).

La préférence doit être **facultative et réversible** : activer les rappels, choisir les jours/créneaux, les heures calmes, une fréquence maximale et un report ; pouvoir se désabonner depuis l’application et révoquer la permission dans le navigateur. Une permission refusée ou retirée doit laisser les leçons et révisions utilisables normalement. Ne pas redemander la permission à chaque visite et ne pas conditionner l’apprentissage à son acceptation.

Une proposition de première version serait une notification générique ouvrant directement la séance disponible. Ne pas inclure dans le texte affiché sur l’écran verrouillé une réponse, une erreur personnelle, le contenu d’un cours ou un token. Le lien désigne une ressource, jamais un secret d’authentification ; si la connexion a expiré, l’utilisateur se connecte puis retrouve une destination interne validée. La destination ne doit pas ouvrir arbitrairement une URL fournie dans le message push.

Le serveur conserverait les préférences, les abonnements actifs et les tâches de rappel dans un stockage durable. La clé VAPID publique est destinée au navigateur ; la clé privée reste dans la configuration secrète du serveur, hors Git et hors contexte des modèles. L’enregistrement, le remplacement et la suppression d’un abonnement doivent être rattachés au profil authentifié, protégés contre les écritures intersites et bornés pour éviter une accumulation d’abonnements invalides.

La passerelle, le service d’envoi et une clé VAPID peuvent constituer une infrastructure commune ; cela n’autorise aucun partage des cours, endpoints d’abonnement push, historiques ou clés de modèles entre comptes. Toute préférence, souscription, tâche de rappel et destination doit porter l’identifiant de compte stable validé côté serveur, puis l’identité de l’appareil concerné. Le scheduler filtre strictement par ce compte avant de lire les éléments dus ou de déclencher une génération avec ses propres modèles. Un identifiant de conversation ou de carte fourni par le client ne suffit jamais à changer de propriétaire.

La planification doit fonctionner quand l’onglet est fermé : un navigateur ou un téléphone ne constitue pas le planificateur. `ctx.workers` sait gérer des tâches d’agents pendant que le serveur fonctionne, mais ne fournit pas un calendrier de rappels durable ni un service exécuté quand le serveur est arrêté. Prévoir un processus serveur supervisé avec file persistante, reprise après redémarrage, identité de tâche et enregistrement du résultat. Il doit respecter la règle d’un seul écrivain par profil ; un éventuel ordonnanceur séparé possède ses données ou passe par une interface autorisée, sans modifier directement les fichiers pédagogiques du cœur.

Le fuseau doit être explicite et configurable ; pour l’usage actuel, tester `Europe/Paris`, y compris les heures absentes ou répétées lors des changements d’heure. Conserver les instants de livraison en UTC et les préférences de créneau avec leur fuseau. Avant chaque envoi, relire le consentement, les heures calmes, la fréquence et l’état des révisions : une tâche devenue inutile doit être annulée. Une identité de rappel et un suivi de tentative évitent les doubles envois après redémarrage ou relance réseau. Traiter les abonnements expirés et distinguer envoi accepté par le service push, réception et ouverture ; aucun de ces événements ne prouve que la personne a révisé.

Un message déjà expédié peut encore arriver après une révision terminée sur un autre appareil. Ne pas promettre son retrait du transport. Utiliser un contenu générique, une durée de vie bornée et, lorsque le service le permet, un regroupement/remplacement des messages. Au clic, recalculer ce qui est dû pour le compte authentifié et afficher un état honnête s’il n’y a plus rien à réviser. Ne pas concevoir de push silencieux servant à calculer FSRS ou à lancer un modèle en arrière-plan.

Avant activation réelle, vérifier avec des appareils de test : autorisation accordée/refusée/révoquée, application fermée, clic nécessitant une reconnexion, deux appareils du même utilisateur, rappel reporté, révision terminée avant l’envoi, redémarrage du serveur et changement d’heure. La livraison Web Push dépend du navigateur, du système, du réseau et des réglages de notification ; ne pas promettre un rappel à la seconde près.

Le protocole distingue l’acceptation d’un message par le service push et sa livraison. Une file durable, des expirations et des tentatives bornées sont donc nécessaires, sans transformer un accusé d’acceptation en preuve de réception. [RFC 8030, sections 5 et 7](https://datatracker.ietf.org/doc/html/rfc8030).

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

## 9. Ordre d’implémentation recommandé

1. **Valider le socle et les comptes isolés** : passerelle, profils/credentials propres, tests d’accès croisés, puis connexion IA autorisée, une vraie session courte, question/réponse, redémarrage et reprise ; ouverture privée depuis le téléphone.
2. **Utiliser le natif** : module 1 du parcours, puis un petit exercice C/C++ avec `coding-questions` et tests positifs/négatifs reproductibles.
3. **Prototype ESP32 limité** : un projet et une cible, compilation isolée, une assertion série déterministe ; pas encore d’édition automatique de plusieurs dépôts.
4. **Relier les observations au tutorat** : questionner la prédiction de l’apprenant, afficher la tentative et les logs utiles, permettre une correction et une nouvelle tentative.
5. **Élargir les scénarios et les outils** : GPIO, interruption, temporisation puis bus ; ajouter les tests de panne, annulation, reprise et absence d’artefact.
6. **Relier fiches et révisions aux étapes** : commencer par une fiche créée explicitement depuis un checkpoint choisi et des cartes Flashcards ; tester ensuite les séances de 3 / 5 / 10 minutes, puis seulement l’automatisation consentie.
7. **Construire le suivi de compétences** à partir des preuves produites, après validation de sa terminologie et des règles de progression ; conserver le graphe, les cartes et les preuves comme objets distincts.
8. **Ajouter les notifications facultatives** après validation des séances : service push, consentement, préférences et planification durable ; tester les appareils réels et les cas de reprise avant l’activation personnelle.
9. **Approfondir PCB et matériel réel** : rapports KiCad et revue de schéma comme aides, puis mesures réelles. Ne pas faire passer une simulation logicielle pour une validation électrique.

Cette séquence permet de vérifier l’intérêt pédagogique de chaque ajout avant de créer un environnement technique complet. Elle conserve le moteur et les cycles natifs, et réduit les modifications à reporter lors des mises à jour upstream.
