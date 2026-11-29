# Extensions utiles pour l’apprentissage de l’embarqué

Recherche du 29 novembre 2026. Cette note distingue les fonctionnalités présentes, les projets communautaires dont le code et le manifeste ont été consultés, et les développements proposés. Aucune extension communautaire n’a été installée ou exécutée pendant cette recherche. Une compatibilité déclarée ne remplace pas un test sur ce fork.

## Extensions déjà fournies

Les quatre identifiants de [`core-plugins.json`](../core-plugins.json) sont livrés avec LearnHarness. Ils sont désactivés à leur première découverte ; activation dans **Réglages → Extensions intégrées**. Ils ne doivent pas être réinstallés comme extensions communautaires sous leur identifiant réservé.

| Extension | Utilité réelle | Limite |
| --- | --- | --- |
| [Flashcards](../plugins/flashcards/README.md) | Cartes créées depuis le graphe ou des documents, révision par rappel actif, planification FSRS-6, statistiques. | La génération utilise un modèle ; la révision des cartes existantes n’en a pas besoin. Pas de génération automatique par chapitre/checkpoint ni de fiche de synthèse structurée. |
| [Coding Questions](../plugins/coding-questions/README.md) | Éditeur de code, tests exécutés sur la réponse exacte, observations persistées et tentatives répétées en pratique. | Exécute avec les privilèges du serveur, sans sandbox OS. Compilateur déjà installé, limite de 30 s et 64 Kio par sortie. |
| [Drawing Pad](../plugins/drawing-pad/README.md) | Dessiner un raisonnement ou un circuit sur une référence de question et joindre le résultat à sa réponse. | Le code d’origine ignore les contacts tactiles ; souris et stylet sont les voies documentées. La vérification mobile de ce fork est distincte. |
| [Rich Code Blocks](../plugins/rich-code-blocks/README.md) | Transforme `tikz`/CircuitikZ/PGFPlots en schémas SVG, `smiles` en structures chimiques et `abc` en partitions. | Rendu statique, sans simulation électrique ni audio. Le plugin et les familles voulues doivent être activés. |

Pour l’électronique, **CircuitikZ est particulièrement utile** pour illustrer des montages avant d’ajouter un simulateur. Flashcards et Coding Questions couvrent déjà une grande partie des besoins de révision et de petits exercices.

Le dépôt contient aussi **UI Showcase** et les exemples **Hello**, **Managed Agent**, **Teaching Extension**. Ce sont des références pour développer et tester une extension, pas des fonctions à activer dans un environnement d’apprentissage personnel. [Carte des exemples](plugin-examples.md).

## Projets communautaires à évaluer

La [liste communautaire awesome-learnharness](https://github.com/tn-lorenz/awesome-learnharness) est un annuaire non officiel. Le code hôte ne fournit pas de place de marché avec installation et audit automatiques. Les projets ci-dessous sont des pistes, pas une liste d’extensions approuvées.

### 1. Learning Paths — parcours, chapitres et checkpoints

[Projet](https://github.com/kerr-mwv/learning-path-plugin), [manifeste](https://github.com/kerr-mwv/learning-path-plugin/blob/main/manifest.json).

Version consultée : **1.0.1**, API 1, minimum déclaré 0.6.0. Le projet construit un cursus ancré dans des sources, associe des sessions Teach/Practice à chaque nœud et conserve des erreurs et artefacts. Il distingue notamment les notions, compétences et checkpoints. C’est la piste la plus proche du cursus électronique/embarqué souhaité.

Il n’apporte pas de calendrier de révision. Son adaptation de création de sessions utilise `/api/chats` et la convention `sessionStorage` `lh.openingPrompt.<id>`, au-delà du seul SDK public. Tester cette frontière et les reprises sur notre version avant adoption. [Adaptateur concerné](https://github.com/kerr-mwv/learning-path-plugin/blob/main/src/native-session-host.ts). Les conversations de l’Architecte et des tuteurs consomment le quota du modèle choisi.

### 2. Lab equipment — utiliser le matériel réellement disponible

[Projet](https://github.com/BoxThatBeat/learnharness-physical-equipment-plugin), [manifeste](https://github.com/BoxThatBeat/learnharness-physical-equipment-plugin/blob/main/manifest.json).

Version consultée : **0.1.0**, API 1, minimum 0.6.1. Un inventaire de composants et d’outils permet au tuteur de proposer des manipulations avec ce matériel. Les exercices refusent des références absentes de l’inventaire ou des quantités indisponibles. C’est directement pertinent pour breadboards, résistances, LEDs, multimètre et ESP32.

La saisie manuelle et la consultation n’appellent pas de modèle. L’import d’une description en texte utilise explicitement le modèle économique, après action de l’utilisateur. Les consignes de sécurité d’un exercice restent à vérifier ; l’inventaire ne certifie pas un montage électrique.

### 3. Question Patterns — varier les vérifications

[Projet](https://github.com/sevenRevy/question-patterns), [manifeste](https://github.com/sevenRevy/question-patterns/blob/main/manifest.json).

Version consultée : **0.1.1**, API 1, minimum 0.6.0. Permet de conserver des formats de question et des groupes de formats, puis de les choisir par session. Pour l’embarqué : prédiction de sortie, identification d’erreur, diagnostic de panne, ordre des étapes ou comparaison de deux mécanismes.

Les formats ajoutent des instructions et exemples au contexte des tours suivants. Cela n’ajoute pas de correction matérielle ou de test d’exécution, et peut augmenter le contexte transmis au modèle. Le diagnostic initial n’est pas étendu par ce projet.

### 4. Anki Bridge — réviser dans Anki

[Projet](https://github.com/Singh-Mehtab/learnharness-anki-bridge), [manifeste](https://github.com/Singh-Mehtab/learnharness-anki-bridge/blob/main/manifest.json).

Version consultée : **0.9.0**, API 1, minimum 0.6.1. Génère des brouillons depuis les idées du graphe, permet leur validation, puis exporte un paquet `.apkg` ou envoie vers Anki Desktop. L’auteur indique des essais sur LearnHarness 0.6.1/macOS ; la compatibilité 0.7.0/Linux reste à établir.

L’export `.apkg` est intéressant pour utiliser l’écosystème mobile et hors ligne d’Anki. Avec le serveur Mimtech, `127.0.0.1:8765` désignerait le serveur, pas le Mac : AnkiConnect ne serait pas joignable sans liaison réseau explicite. Préférer d’abord l’export, sans exposer AnkiConnect sur Internet. La rédaction des cartes consomme le modèle ; Anki gère ensuite sa propre planification, séparée des Flashcards natives.

### 5. Map — preuves d’apprentissage, à garder expérimental

[Projet et état](https://github.com/Jeshroop/learnharness-plugins/tree/main/map), [manifeste](https://github.com/Jeshroop/learnharness-plugins/blob/main/map/manifest.json).

Version consultée : **0.1.1**, API 1, minimum 0.6.1. Relie des tentatives aux idées et calcule un état depuis un journal de preuves et une estimation BKT. C’est une référence intéressante pour notre futur suivi des compétences.

Le README le qualifie de précoce et indique que ses outils de tuteur n’ont pas encore été éprouvés dans un vrai quiz. Une partie de sa structure exploite `relations.jsonl`, produit par un hôte modifié. Il faut donc évaluer ses règles et ses frontières de données avant de lui confier le suivi de maîtrise.

### Autres pistes, moins prioritaires

- [Math Formula Questions](https://github.com/GGabrielDev/learnharness-math-integration) : formules, dérivations et premières vérifications déterministes/symboliques. Le projet se présente comme un scaffold, pas une correction de production ; sa qualification dans l’hôte est encore à faire.
- [Sketch](https://github.com/Jeshroop/learnharness-plugins/tree/main/sketch) : tableau Excalidraw avec formes modifiables et sauvegarde de dessins. L’auteur annonce surtout des essais avec un hôte simulé ; son intérêt doit être comparé au Drawing Pad intégré.
- Les plugins de synchronisation Git/GitHub sont surtout utiles à plusieurs installations indépendantes. Le téléphone et le Mac qui consultent le même serveur Mimtech partagent déjà le même profil. Ajouter une seconde voie d’écriture/synchronisation augmenterait ici les risques sans besoin établi.

## Fiches pratiques : une implémentation de référence existe

Le fork **JoaoLuz-pixel/learnharness** annonce une fonction **Cheat sheets** dans sa version 0.7.4, basée sur 0.7.0 : ajout d’une réponse ou d’une sélection à une fiche par session, édition manuelle et exports PDF/Word/Markdown/texte. [Rapport de l’auteur dans les discussions upstream](https://github.com/amosblomqvist/learnharness/discussions/965).

Il s’agit d’une évolution du cœur de ce fork, pas d’un plugin prêt à installer. Elle peut servir de référence pour concevoir une extension maintenable, avec provenance et export, sans reprendre aveuglément tous ses changements. Elle ne résout pas à elle seule la création automatique d’une fiche par chapitre/checkpoint ni les courtes séances de révision personnalisées.

## Ce qu’il resterait à développer

| Besoin | Base existante | Ajout proposé |
| --- | --- | --- |
| Fiche pratique à la fin d’un chapitre/checkpoint | Sessions, sources, graphes ; référence Cheat sheets | Synthèse structurée avec provenance, méthode, exemple, erreurs et exercice ; génération explicite ou automatisation consentie. |
| Réviser pendant 3–5 minutes | Flashcards FSRS-6 et pratique native | File courte bornée par le temps disponible, reprise sans perdre les résultats et liens vers les explications. Aucun second moteur de répétition. |
| Atelier ESP32/Wokwi | Coding Questions, outils de plugins | Compilation isolée, simulation, logs série, scénarios et retour pédagogique. |
| Compétences et erreurs transversales | Réponses et tentatives natives, exemple Map | Projection auditable de preuves, distincte du graphe de connaissances et de l’auto-évaluation. |

Aucun plugin LearnHarness prêt à l’emploi pour Wokwi n’a été trouvé dans les recherches ciblées effectuées. Cela n’établit pas qu’il n’en existe aucun. Wokwi fournit en revanche des [skills officiels utilisables par Codex/Claude Code](https://docs.wokwi.com/wokwi-ci/agent-skills) et un [serveur MCP expérimental](https://docs.wokwi.com/wokwi-ci/mcp-support). Ils apportent les outils de simulation ; un plugin LearnHarness doit encore les relier aux tentatives et au dialogue pédagogique. Un token CLI Wokwi est requis ; l’accès et ses éventuels coûts sont distincts de l’abonnement IA.

## Ordre recommandé

1. Utiliser les quatre extensions intégrées, avec les familles CircuitikZ pertinentes et quelques exercices synthétiques.
2. Évaluer Learning Paths et Lab equipment dans un profil jetable, puis seulement envisager leur adoption.
3. Relier les chapitres/checkpoints aux fiches et aux Flashcards existantes.
4. Ajouter l’atelier ESP32 et son exécuteur isolé.
5. Évaluer Anki Bridge si la révision hors connexion devient un besoin ; garder Map et les correcteurs symboliques expérimentaux en observation.

Les plugins sont du code de confiance avec les privilèges du processus hôte. Avant toute installation : lire le backend, figer une version, vérifier la licence et les contrats utilisés, puis tester dans un profil sans données ni clés personnelles. Cette recherche ne constitue pas un audit de sécurité exhaustif des projets communautaires.
