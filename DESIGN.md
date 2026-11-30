---
version: alpha
name: LearnHarness personal fork
description: Un carnet de raisonnement technique, partagé entre navigateur et Electron.
colors:
  background: '#141414'
  foreground: '#e6e6e6'
  surface: '#1c1c1c'
  border: '#434343'
  muted: '#8d8d8d'
  danger: '#ef4444'
  success: '#22c55e'
  warning: '#f59e0b'
typography:
  body:
    fontFamily: 'Source Sans 3, ui-sans-serif, system-ui, sans-serif'
    fontSize: '16px'
    lineHeight: '1.5'
  utility:
    fontFamily: 'JetBrains Mono, ui-monospace, SFMono-Regular, monospace'
  heading:
    fontFamily: 'lh-cmu, serif'
rounded:
  DEFAULT: '8px'
  sm: '4px'
  lg: '12px'
  xl: '16px'
spacing:
  unit: '4px'
  sidebar: '18rem'
  composer-max: '46rem'
components:
  button: {}
  dialog: {}
  navigation: {}
  composer: {}
---

# LearnHarness — contexte de conception

## Overview

Application pédagogique personnelle pour comprendre des sujets techniques par le raisonnement, puis les pratiquer. Le cadre visuel est celui du produit upstream : un carnet de travail sobre, un graphe de connaissances et une conversation de premier plan. Le logo, les thèmes, les trois familles typographiques et le langage des composants sont conservés.

Cette évolution adapte le même produit au navigateur mobile et ajoute français/anglais. Elle ne crée ni une seconde application ni un nouveau moteur pédagogique. Aucun marché japonais ni autre langue supplémentaire n’est actuellement ciblé.

Les fiches pratiques, les séances de révision courtes et les rappels prolongent ce carnet de travail. La fiche décrit une méthode et ses sources ; la carte entraîne le rappel ; l’étape validée organise le parcours. Aucun de ces éléments ne doit devenir une jauge décorative de maîtrise.

La signature existante reste le graphe de raisonnements associé à la leçon. Les écrans de configuration restent utilitaires ; pas de cartes décoratives, de nouvelle palette ou de refonte marketing.

**Propriété des tokens : modèle B.** `src/core/themes.ts` et `app/globals.css` sont les sources d’exécution canoniques. Les valeurs ci-dessus reflètent le thème sombre par défaut ; `AppearanceProvider` applique les thèmes et personnalisations. Ce document n’est pas un générateur CSS.

## Colors

Les surfaces sont distinguées par leur fond et leur bordure. Les couleurs sémantiques gardent leur sens entre thèmes : erreur/suppression, réussite, avertissement. Le texte et les libellés accompagnent toujours la couleur. Le choix de langue ne change pas le thème.

| Rôle | Propriété CSS | Consommateurs |
| --- | --- | --- |
| Fond et texte | `--background`, `--foreground` | cadre, navigation, contenu |
| Surface | `--card`, `--popover` | fenêtres, menus, compositeur |
| Limites | `--border` | fenêtres, champs, séparation |
| Texte secondaire | `--muted-foreground` | détails et aides |
| États | `--lh-error`, `--lh-success`, `--lh-warning` | erreurs, résultats, avertissements |

Le texte secondaire des presets Ivory et Catppuccin Latte conserve sa teinte et atteint au moins 4,5:1 sur son fond, sa surface et son survol. Les autres presets et les couleurs personnalisées restent sous le contrôle existant. Pour le code, `components/ai-elements/code-contrast.ts` adapte les quatre encres GitHub Light insuffisantes sur les fonds clairs existants ; le résultat public de Shiki est cloné, sans changer le contenu ni les encres sombres.

## Typography

Le texte pédagogique utilise Source Sans 3, le chrome et le code JetBrains Mono, les titres de session CMU Serif selon le réglage existant. `app/layout.tsx` charge les polices ; `globals.css` définit `--font-prose`, `--font-ui`, `--font-mono`, `--font-title` et `--lh-prose-size`. Les personnalisations passent par le mécanisme d’apparence existant.

Le français conserve accents, apostrophes et ponctuation lisibles. La langue HTML suit le choix actif. Le code, les identifiants, les unités techniques et les contenus utilisateur/modèle ne sont pas traduits comme des libellés d’interface. Les champs mobiles gardent une taille lisible ; le zoom reste disponible.

## Layout

Le rythme existant suit les unités Tailwind de 4 px. La navigation desktop mesure 18 rem ; le compositeur est plafonné à 46 rem. Le contenu s’adapte à la largeur disponible ; les blocs techniques longs peuvent défiler horizontalement sans élargir toute la page.

Sous 928 px, la navigation web utilise un tiroir superposé plutôt que de réduire la leçon. Le tiroir réutilise `HostDialog` et son autorité de focus. La préférence desktop reste indépendante de l’ouverture temporaire sur téléphone. Les rubriques des réglages défilent horizontalement au-dessus du contenu. Le clavier virtuel et les zones sûres doivent laisser l’action d’envoi atteignable.

Le clavier iOS peut déplacer l’origine visible sans réduire le document. `SidebarProvider` porte la géométrie mobile canonique : `--lh-mobile-height` et `--lh-mobile-top` suivent `visualViewport` lors de ses événements `resize` et `scroll`, à l’échelle 1. La frame principale et le tiroir sont fixes et suivent cette origine ; le pincement reste sous l’autorité du navigateur, puis la géométrie reprend au retour à l’échelle 1. Ces variables et leurs abonnements sont retirés en quittant le mode mobile. Le défilement, le focus et les autres portails conservent leurs propriétaires existants.

La coque mobile garde son fond sur toute la largeur et réserve les insets latéraux déclarés par le système pour son contenu. Le tiroir portaled utilise ces mêmes insets pour sa position et sa largeur maximale. Les contrôles visent ainsi le rectangle sûr déclaré ; les captures du simulateur ne prouvent pas une occlusion par un masque physique.

La recherche de sessions conserve son nom accessible et son raccourci. Sa bulle d’aide est affichée sur ordinateur et masquée dans la navigation mobile.

## Elevation & Depth

Le contenu ordinaire reste plat. Les fenêtres, menus, compositeurs et surfaces flottantes utilisent les bordures/ombres existantes pour leur superposition. Le tiroir mobile masque et rend inerte le contenu couvert ; un simple déplacement visuel ne suffit pas.

## Shapes

La gamme existante est de 4/8/12/16 px selon le rôle. Les compositeurs et certains boutons restent arrondis selon leur recette actuelle. Les icônes Lucide et le logo upstream sont conservés.

## Components

| Capacité | Propriétaire canonique | Évolution autorisée |
| --- | --- | --- |
| Navigation | `SidebarProvider`, `SessionsSidebar`, `TopBar` | tiroir web mobile, barre desktop existante |
| Fenêtres et focus | `HostDialog`, `interaction-layers.tsx`, hôte `settings-dialog-provider` | réutilisation, contexte feuille unique, pas de second gestionnaire modal |
| Champs/réglages | `components/settings/controls.tsx` | retours à la ligne et géométrie mobile |
| Menus de modèles | `MenuShell`, `model-menu.tsx` | conserver clavier, ancrage et collisions |
| Langue | `LocaleProvider`, `useTranslate`, `UiText` | catalogue français, source anglaise conservée |
| Sélecteur de langue | `LanguageSetting` | select natif ; présentation du popup déléguée à l’OS |
| Installation | `InstallApp`, manifeste Next | instructions et métadonnées, sans promesse hors ligne |
| Connexion hébergée | `gateway/ui.mjs`, `AccountProvider`, `AccountAccess` | portail sobre, identité visible, vérification et reconnexion explicites |
| Clés de fournisseurs | `SecretInput` | masquées par défaut, action afficher/masquer accessible et traduite |
| Réponses et brouillons | contrats de session existants | aucun changement de langue ne les efface |
| Fiches pratiques | pages `/study`, `CheckpointPanel`, `HostMarkdown` | bibliothèque paginée, lecture et édition, provenance et versions |
| Révision rapide | pages `/review`, service de séance et adaptateur Flashcards | budget 3/5/10 minutes, pause et reprise sans note automatique |
| Automatisation des fiches | `StudyGenerationSettings`, préférences Study | activation explicite avec confirmation du coût, modèle personnel et consentements natifs conservés |
| Rappels | `RemindersSection`, `HostDialog`, client Push et worker statique | résumé dans Général, brouillon conservé, accord par appareil, contenu générique |
| Switch tactile | `Toggle` dans `settings/controls.tsx` | `touchTarget` agrandit le bouton à 44 px en conservant la piste compacte |

Le focus clavier doit être visible. Les principaux contrôles mobiles doivent viser une cible tactile de 44 px ; aucun état ne dépend uniquement du survol. Une action occupée ou indisponible reste expliquée. Les formulaires, erreurs et mutations conservent les mécanismes de récupération existants.

Sur l’hébergement multiutilisateur, chaque compte possède une origine distincte. La session reste valide 365 jours depuis la dernière activité, se renouvelle à l’usage et peut être révoquée. Le retour depuis un onglet ou une page mise en sommeil déclenche une vérification avant de réafficher le contenu privé. Une erreur réseau propose Réessayer. Une session expirée propose une reconnexion complète. Le mode local reste utilisable sans passerelle de comptes.

La navigation distingue « Fiches pratiques », « Révision rapide » et les « Fiches de révision » du plugin Flashcards. Le compagnon de session est une divulgation non modale via `Collapsible`, fermée au départ et montée uniquement à l’ouverture ; il ne déplace pas les questions dans le flux de conversation. Les réglages restent dans la fenêtre Général. La taille des contrôles s’adapte au toucher sans modifier la palette, les polices ou la piste des anciens switches.

Dans Flashcards, la table des paquets sur mobile a une largeur minimale de 51 rem et la colonne du nom une largeur minimale de 192 px. Les trois colonnes se parcourent par défilement horizontal dans la table. Toucher le libellé d’une case met la ligne en évidence et laisse le navigateur activer la case, sans déplacement de la ligne sous le doigt. La présentation sur ordinateur est conservée.

Les rappels ouvrent leur formulaire dans un `HostDialog` imbriqué ; le brouillon garde ses valeurs lors d’un conflit ou d’un changement de langue. Les horaires utilisent des champs natifs `time` et la langue de notification un `select` natif : leurs popups restent sous l’autorité de l’OS. Désabonner un appareil possède sa confirmation distincte dans le même système de fenêtres.

## Do's and Don'ts

- Réutiliser les primitives et les tokens du produit ; comparer un écran modifié à son écran voisin.
- Traduire des messages d’application à la frontière d’affichage, avec des paramètres explicites pour les valeurs.
- Conserver le texte source dans les enregistrements et préserver les brouillons pendant la bascule de langue.
- Ne pas traduire arbitrairement le DOM, les réponses des modèles, le code ou les titres saisis par l’utilisateur.
- Ne pas ajouter de cache hors ligne des conversations, clés ou réponses API pour obtenir une installation PWA.
- Vérifier 390, 768 et 1280 px, français/anglais, thème clair/sombre et navigation clavier ; distinguer ces vérifications d’un vrai appareil mobile.
