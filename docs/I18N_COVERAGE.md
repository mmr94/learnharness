# Traduction de l’interface français / anglais

État du catalogue au 29 novembre 2026. Ce document distingue la couverture des
messages de la vérification de chaque écran en fonctionnement.

## Périmètre

`lib/locales/fr.json` contient les traductions françaises des messages de
l’application. L’anglais est le texte source. Le catalogue couvre la navigation,
les réglages, les questions, les exercices, le graphe, les états, les infobulles,
les libellés d’accessibilité et les messages d’erreur utilisateur recensés.

Le catalogue comprend aussi les écrans de fiches pratiques, la confirmation des
étapes, la création et les versions des fiches, la liaison aux cartes existantes,
les révisions rapides et les réglages des rappels. La langue des notifications
est un choix enregistré séparément de la langue de l’interface.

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
- À la validation de la phase fiches/révisions/rappels, le catalogue compte
  **1 541 messages**. Le contrôle vérifie les noms **et le nombre d’occurrences**
  des paramètres, sans doublon ni valeur vide. Les libellés dynamiques sont
  contrôlés en complément des appels littéraux : erreurs, confirmations,
  provenance, statuts de génération, autoévaluations et états des appareils.
- La relecture des rappels conserve la différence entre acceptation par le
  service de notifications et réception effective, entre déconnexion et
  désabonnement de l’appareil, et entre retrait côté serveur et côté navigateur.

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
| Practical sheet | Fiche pratique |
| Flashcards | Fiches de révision |
| Review card | Carte de révision |
| Quick review | Révision rapide |
| Checkpoint | Étape à valider |

Une fiche pratique rassemble une méthode, un exemple et des points d’attention.
Une carte sert au rappel espacé. Confirmer une étape enregistre un choix et ses
éléments d’origine ; ni cette confirmation ni une fiche générée ne constituent
une preuve de maîtrise. Les évaluations de rappel décrivent la réponse de
l’apprenant, sans devenir un score de compétence.

Le français emploie le vouvoiement. Les valeurs de code, les noms des API, les
unités techniques et les noms des fournisseurs sont préservés. Un coût inconnu
reste indiqué comme inconnu ; il n’est jamais assimilé à un service gratuit.

Les phrases interpolées sont traduites en entier lorsque l’ordre des mots ou
l’accord diffère : les fragments de phrases indépendants ne suffisent pas pour
les suppressions, les sélections, les versions ou les noms de dossiers.

Les noms des appareils, des modèles, des leçons et des étapes restent des valeurs
littérales dans les paramètres. Les exemples, les extraits de leçon, les
questions et réponses des cartes, les documents et les brouillons ne sont jamais
traduits au changement de langue de l’interface.

## Reproduire le contrôle de données

Depuis la racine du dépôt, ce contrôle utilise uniquement Python et ne lance
aucune requête IA :

```sh
python3 - <<'PY'
import collections, json, pathlib, re
pairs = json.loads(pathlib.Path('lib/locales/fr.json').read_text(), object_pairs_hook=list)
messages = dict(pairs)
assert len(pairs) == len(messages), 'Clés dupliquées'
for source, target in messages.items():
    assert isinstance(target, str) and target.strip(), source
    fields = lambda text: collections.Counter(re.findall(r'\{\w+\}', text))
    assert fields(source) == fields(target), source
print(len(messages), 'messages valides')
PY
```

Les tests d’interaction de la couche de langue sont dans
[`tests/i18n.test.tsx`](../tests/i18n.test.tsx). Ils contrôlent notamment
l’isolation des arbres rendus côté serveur, la conservation du contenu de
l’apprenant et le changement de langue sans remonter son éditeur.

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
