# Traduction de l’interface français / anglais

État du catalogue au 29 novembre 2026. Ce document distingue la couverture des
messages de la vérification de chaque écran en fonctionnement.

## Périmètre

`lib/locales/fr.json` contient les traductions françaises des messages de
l’application. L’anglais est le texte source. Le catalogue couvre la navigation,
les réglages, les questions, les exercices, le graphe, les états, les infobulles,
les libellés d’accessibilité et les messages d’erreur utilisateur recensés.

Les noms des fournisseurs, des modèles et des polices restent inchangés. Les
commandes, identifiants, chemins et exemples techniques ne sont pas traduits.
Les réponses du tuteur, les documents, le code et les textes de l’apprenant ne
doivent jamais passer par le traducteur de l’interface.

Les extensions intégrées possèdent leurs propres traductions dans leurs sources.
Leurs noms et descriptions affichés par l’hôte figurent aussi dans le catalogue
principal. Une extension communautaire inconnue reste responsable de ses textes.

## Vérification du catalogue

- L’inventaire initial des composants a recensé 536 messages directement affichés
  et 304 autres candidats, principalement des messages dynamiques ou des erreurs.
- Tous les messages de prose directement affichés de cet inventaire ont une
  traduction. Les neuf exceptions sont des marques, commandes, chemins et exemples
  typographiques : `ChatGPT`, `Claude Code`, `LearnHarness`, `npm run build`,
  `dist/manifest.json`, `data/`, `dist/`, `Aa`, `ai`.
- Le catalogue initial a été complété par les messages interpolés, les raccourcis,
  les noms des langues de dictée, les messages de connexion et de consentement,
  les descriptions des extensions et les commandes mobiles.
- Une vérification JSON contrôle l’absence de clés dupliquées et de valeurs
  vides. Chaque traduction conserve exactement les noms des paramètres
  d’interpolation de sa source : `{count}`, `{version}`, `{value0}`, etc.
- Une relecture indépendante a vérifié la terminologie, les conséquences des
  actions destructives et les avertissements concernant les fournisseurs IA.

Les chaînes internes destinées aux développeurs, les tracés SVG et les noms de
polices ont été exclus de l’inventaire à traduire. Les formats sans mots, comme
`{value0}/{value1}` et `{value0}px`, peuvent utiliser le texte source.

## Conventions

| Texte source | Interface française |
| --- | --- |
| Teacher | Tuteur |
| Prober | Évaluateur |
| Teaching | Apprentissage |
| Practice | Entraînement |
| Problem | Exercice |
| Knowledge graph | Graphe de connaissances |
| Plugin | Extension |
| Strong / Cheap / Vision | Puissant / Économique / Vision |

Le français emploie le vouvoiement. Les valeurs de code, les noms des API, les
unités techniques et les noms des fournisseurs sont préservés. Un coût inconnu
reste indiqué comme inconnu ; il n’est jamais assimilé à un service gratuit.

Les phrases interpolées sont traduites en entier lorsque l’ordre des mots ou
l’accord diffère : les fragments de phrases indépendants ne suffisent pas pour
les suppressions, les sélections, les versions ou les noms de dossiers.

## Maintenance et limites

Ajouter toute nouvelle chaîne d’interface au catalogue et utiliser le traducteur
au point de rendu. Prévoir un message singulier et un message pluriel lorsque
l’accord le demande. Vérifier aussi les erreurs, les infobulles et les noms
accessibles des commandes sans texte visible.

Le retour au texte source permet de lire un message ajouté par une future mise
à jour upstream sans casser l’écran ; il ne constitue pas une traduction. Un
inventaire statique ne prouve ni l’exhaustivité des messages venant d’un service
externe, ni la qualité de toutes les combinaisons dynamiques en fonctionnement.
La validation visuelle et les tests de changement de langue complètent ce contrôle
du catalogue ; consulter les rapports de validation de la livraison pour les
écrans et scénarios réellement exécutés.
