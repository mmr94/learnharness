# Électronique et informatique embarquée — du circuit électrique au firmware

Programme préparé le 29 novembre 2026 pour les sessions natives Teach et Practice de LearnHarness. Les outils de fiches/révision de phase 2 sont déployés et leurs contrôles indépendants passent ; la transaction de livraison est confirmée `COMMITTED`. Ce document ne représente pas une évaluation déjà passée ni un cours généré par un modèle connecté. Le niveau de départ reste à mesurer dans l’application. Le parcours de connexion Chrome en HTTPS de production est vérifié. Une fixture Chrome authentifiée confirme aussi la conservation du worker au login direct et sa suppression au logout avec API `401`, sans souscription ni notification réelle. Les téléphones et les notifications physiques restent non validés.

**Réserve mobile — retour utilisateur :** la PWA ajoutée à l’écran d’accueil d’un iPhone est jugée insuffisamment responsive et ergonomique. L’utilisateur n’a pas testé Safari en onglet ni Android ; la portée du problème et sa cause restent à déterminer. Les contrôles à 390/768/1 280 px restent valables pour les scénarios exécutés et ne constituent pas une validation complète de l’ergonomie mobile. La recherche d’outils de QA est en cours ; aucune correction UI ni nouvelle suite n’a été réalisée pour ce retour. Voir [MOBILE_VALIDATION.md](MOBILE_VALIDATION.md).

La suite globale de phase 2, avant le correctif Chrome décrit ci-dessous, compte 5 956 tests : 5 954 réussis, deux ignorés, aucun échec ni annulation. La livraison du correctif sans plan a été contrôlée sur le serveur : une vraie leçon vide retourne ses sources avec `200` et `nodes: []`. Les contrôles d’interaction navigateur décrits ci-dessous restent ceux de la fixture compilée, sans les confondre avec des essais sur téléphone physique.

## Démarrer avec les fonctions natives

1. Sur la version hébergée, se connecter à son compte personnel, puis configurer sa propre connexion IA autorisée et les emplacements de modèles requis. Aucun abonnement du propriétaire ni secret d’un autre compte n’est partagé. Ne pas ajouter de clé API pour contourner un problème d’abonnement.
2. Créer un dossier de sessions portant le titre de ce parcours.
3. Ouvrir une session **Apprendre / Teach** et utiliser le message ci-dessous. Le tuteur commence par évaluer les prérequis, puis construit le plan de la première leçon.
4. Consacrer une session à un objectif précis. Un module peut demander plusieurs leçons ; les douze modules ne doivent pas devenir une unique leçon surchargée.
5. Ouvrir des sessions **Entraînement / Practice** pour résoudre des problèmes sans voir la méthode à appliquer d’avance. Réutiliser les sources ou notions pertinentes du graphe.

Les libellés peuvent être français ou anglais selon la langue choisie pour l’interface. Ce choix ne traduit pas les anciens messages. Demander explicitement au tuteur d’enseigner en français si nécessaire.

La séparation par compte est implémentée et a passé les contrôles automatisés et les tests HTTPS de deux comptes synthétiques. Chaque utilisateur dispose de ses cours, graphe, cartes, échéances de révision, réglages et connexions IA. Les preuves et limites sont consignées dans [MULTIUSER_DESIGN.md](MULTIUSER_DESIGN.md), [LOCAL_SETUP.md](LOCAL_SETUP.md) et [DEPLOYMENT.md](DEPLOYMENT.md). Cela ne constitue pas une validation pédagogique avec un modèle réel.

### Message de départ prêt à envoyer

```text
Je souhaite suivre un parcours intitulé « Électronique et informatique embarquée — du circuit électrique au firmware ».

Mon objectif final est de concevoir, programmer, tester et expliquer un petit système embarqué autour d’un ESP32, puis de préparer son schéma et son PCB. Je souhaite comprendre les causes et les compromis, pas seulement recopier du code.

Enseigne-moi en français, en conservant les noms exacts des composants, API, registres, commandes et extraits de code. Commence par évaluer mon niveau réel en mathématiques utiles, électricité et programmation. Ne suppose aucune maîtrise parce que je connais un mot. Demande mon raisonnement et adapte la première leçon à mes réponses.

Le programme global comprend :
1. Électricité fondamentale
2. Composants électroniques
3. Microcontrôleurs et C/C++
4. GPIO, interruptions et timers
5. FreeRTOS et systèmes temps réel
6. PWM, ADC, DAC et DMA
7. UART, SPI, I²C, CAN
8. Capteurs, actionneurs et alimentations
9. ESP-IDF et architecture firmware
10. Communication IoT
11. KiCad et conception PCB
12. Projet embarqué complet

Aujourd’hui, limite-toi à l’évaluation initiale puis au premier objectif raisonnable d’électricité fondamentale. Construis son plan de prérequis avec les outils natifs. Pose des questions progressives, demande une prédiction avant une explication et reprends les erreurs de raisonnement avant de bâtir dessus.

Sépare les explications, les exercices de calcul, le code testé sur ordinateur, les simulations et les mesures sur une carte réelle. N’annonce jamais une compilation, une simulation ou une mesure qui n’a pas été exécutée. Si un outil ou un composant n’est pas disponible, propose d’abord un exercice conceptuel adapté.

À la fin de la leçon, propose un exercice de transfert et les prérequis à reprendre dans la session suivante. Ne considère pas la présence d’une notion dans le graphe comme une preuve de ma maîtrise.
```

## Programme et preuves attendues

Les activités sont des propositions pour le tuteur et l’apprenant, à adapter après l’évaluation. Elles ne sont pas préchargées dans un moteur d’exercices. Aucun matériel ni service supplémentaire n’est nécessaire pour commencer le premier module.

| Module | Objectif de compréhension | Activité progressive | Preuve à rechercher |
| --- | --- | --- | --- |
| 1. Électricité fondamentale | Relier charge, courant, tension, résistance, puissance et énergie ; lire un circuit simple. | Prédire puis calculer les courants et tensions d’un montage résistif ; expliquer série/parallèle et l’effet d’un changement. | Raisonnement avec unités, ordre de grandeur cohérent et vérification par une méthode indépendante. |
| 2. Composants électroniques | Comprendre le rôle et les limites des résistances, condensateurs, diodes, transistors et régulateurs. | Choisir une résistance de LED, expliquer une charge RC et le rôle d’une résistance de rappel ; lire une fiche technique guidée. | Choix justifié par les valeurs limites et les tolérances, sans confondre modèle idéal et composant réel. |
| 3. Microcontrôleurs et C/C++ | Relier CPU, mémoire et périphériques au programme ; manipuler types, bits, pointeurs et durée de vie. | Écrire de petites fonctions testables : masque de bits, conversion, tampon circulaire ou machine à états. | Tests réellement exécutés sur les cas normaux et limites, puis explication de la mémoire et des erreurs possibles. |
| 4. GPIO, interruptions et timers | Distinguer scrutation, interruption et temporisation ; éviter les attentes bloquantes inutiles. | Prédire un chronogramme, traiter un bouton avec rebonds et générer une action périodique. | Chronogramme et comportement observé concordants ; explication des contraintes d’une routine d’interruption. |
| 5. FreeRTOS et temps réel | Comprendre tâches, ordonnancement, files, synchronisation et échéances. | Décomposer acquisition et traitement ; provoquer puis corriger une course ou une inversion de priorité sur un exemple adapté. | Reproduction du défaut, correction expliquée et test sous charge ; distinction entre temps réel et simple rapidité. |
| 6. PWM, ADC, DAC et DMA | Relier fréquence, rapport cyclique, résolution, échantillonnage et transfert de données. | Dimensionner un PWM et convertir une valeur ADC ; étudier ensuite une acquisition tamponnée. | Calculs et limites justifiés. Vérifier sur la cible choisie quels périphériques existent réellement ; tous les ESP32 n’ont pas les mêmes capacités. |
| 7. UART, SPI, I²C, CAN | Comparer topologie, trames, horloge, adressage et contraintes électriques. | Décoder une trame, lire un capteur puis diagnostiquer une absence de réponse ou une mauvaise configuration. | Explication à partir du protocole et d’une observation reproductible ; distinguer contrôleur logique et transceiver physique. |
| 8. Capteurs, actionneurs et alimentations | Dimensionner interfaces, courant, découplage, protections et budget énergétique. | Concevoir une chaîne capteur → acquisition → décision → actionneur en basse tension. | Budget de puissance, choix des composants, erreurs de câblage recherchées et limites de mesure documentées. |
| 9. ESP-IDF et architecture firmware | Organiser composants, configuration, erreurs, journaux et tests. | Reprendre le projet fil rouge en composants séparés ; ajouter une interface testable et une stratégie de traitement des erreurs. | Build reproductible, dépendances explicites, tests pertinents et explication du chemin d’exécution au démarrage. |
| 10. Communication IoT | Comprendre connexion, messages, identité, reprise réseau et mise à jour. | Publier une mesure sur un service de test autorisé ; simuler coupure, reconnexion et données invalides. | Comportement dégradé explicite, reprise contrôlée et absence de secrets dans le code ou les journaux. |
| 11. KiCad et conception PCB | Passer des exigences au schéma puis au placement/routage et aux fichiers de fabrication. | Représenter le circuit du projet, associer les empreintes, vérifier les règles puis préparer une revue. | Rapports ERC/DRC examinés, connectique et polarités contrôlées, décisions de placement justifiées ; pas seulement une image de carte. |
| 12. Projet embarqué complet | Intégrer circuit, firmware, tests et documentation dans un système explicable. | Finaliser le projet fil rouge avec scénarios nominaux et de panne, puis présenter ses compromis. | Démonstration reproductible, résultats datés, limites connues, mesures réelles si matériel disponible et capacité à corriger une variante. |

## Projet fil rouge proposé

Une **station de mesure basse tension** avec un capteur, une indication locale et une communication IoT permet de relier les modules. Le choix exact du capteur, de la carte ESP32, de l’alimentation et du protocole doit être décidé avec l’utilisateur avant d’acheter du matériel ou de générer un PCB.

Au départ, le tuteur peut utiliser des valeurs synthétiques et de petits programmes C/C++. Une simulation vient ensuite, quand le plugin de laboratoire et ses outils sont disponibles. La carte physique et le PCB servent à vérifier des contraintes que les tests logiciels ne couvrent pas.

## Réutiliser les extensions présentes

- **Coding Questions** : utile pour les petits exercices de programmation. L’activer explicitement dans les extensions intégrées, puis vérifier que le compilateur requis est disponible sur la machine qui exécute le serveur. Un serveur distant n’utilise pas automatiquement les outils installés sur le Mac.
- **Drawing Pad** : peut accompagner une explication de circuit ou de chronogramme ; un dessin n’est pas une simulation électrique.
- **Flashcards** : à évaluer pour les révisions de faits et de relations. Les utiliser en complément d’exercices de transfert et de diagnostic.
- **Rich Code Blocks** : améliore la présentation des extraits, sans remplacer leur compilation ou leurs tests.

Ces extensions sont découvertes désactivées par défaut. Leur présence dans les sources ne signifie pas qu’elles sont actives dans le profil personnel.

## Suivi sans fausse précision

Après une séance, conserver dans la conversation l’objectif, la réponse initiale, le raisonnement, l’aide reçue et le résultat observé. Lors d’une reprise, demander au tuteur un problème différent avant de conclure à la rétention.

Ce suivi et les futures recommandations de révision sont propres au compte de l’apprenant. Les résultats d’un autre utilisateur ne doivent pas changer sa progression, ses échéances FSRS ou sa sélection de modèles.

Le dossier de sessions, le parcours natif, les conversations et le graphe assurent l’organisation et la mémoire. La phase 2 ajoute des fiches versionnées avec preuves et des séances courtes, sans les transformer en score de maîtrise. Un tableau transversal de compétences reste une évolution distincte dans [ROADMAP_PERSONNALISATION.md](ROADMAP_PERSONNALISATION.md).

Dans le code de phase 2, le tuteur peut proposer un checkpoint lié à un nœud réel et à des réponses sauvegardées. La confirmation humaine reste une action séparée ; un résultat non évalué n’est pas présenté comme une réussite. Une fiche conserve ses versions, sources et preuves. Sa génération manuelle ou automatique utilise le modèle Économique du compte ; le mode automatique reste désactivé par défaut pour les autres comptes et exige un opt-in ainsi que le consentement natif d’arrière-plan. La décision utilisateur est validée : **l’IA propose la fin d’étape, l’humain confirme, puis la fiche est générée automatiquement**. L’option `automaticGeneration=true` est appliquée et relue pour `owner` ; le défaut des autres comptes demeure désactivé. Ce choix ne connecte aucun fournisseur et n’accorde pas son consentement d’arrière-plan.

Le cycle implémenté relie checkpoint avec preuves → fiche → cartes → séance courte ; il peut accompagner les chapitres du parcours sans inventer leur validation. L’import de cartes réutilise Flashcards/FSRS sans remise à zéro. Les séances de 3 / 5 / 10 minutes comptent le temps actif, permettent une pause/reprise et ne notent jamais une carte automatiquement ; un acquittement incertain doit être réconcilié avant la suite. Le retour sur les erreurs et l’exercice de transfert restent des moyens de vérifier ce que les cartes seules ne démontrent pas.

Les rappels Web Push sont implémentés en phase 2 mais non activés sur un appareil réel par les tests : calendrier choisi et permission de chaque appareil sont deux accords séparés. Ils ouvrent la page de révision après authentification et signalent les cartes à réviser ou les nouvelles cartes disponibles dans la limite quotidienne du paquet. Leur livraison physique n’est pas garantie ni encore vérifiée. La version web ne fournit pas de cache pédagogique hors ligne. Voir [PWA.md](PWA.md) et le bilan intégré [STUDY_VALIDATION.md](STUDY_VALIDATION.md).

## Validation encore nécessaire

La connexion personnelle ChatGPT est confirmée après les contrôles de stockage, interface, isolation et déploiement de phase 2 : fournisseur disponible, compte connecté, usage du plan activé et aucune erreur de connexion/catalogue. Le relais temporaire est fermé. Aucun appel IA n’a été lancé par le responsable ; le modèle choisi et la qualité d’une vraie réponse restent à vérifier. Après sélection personnelle du modèle et des consentements, vérifier dans une vraie session : question initiale, réponse de l’apprenant, plan proposé, première leçon, exercice, sauvegarde et reprise après redémarrage. Le contenu de ce fichier et les tests avec fournisseurs synthétiques ne prouvent ni la qualité d’un cours généré ni le fonctionnement d’un firmware ou d’un circuit réel.
