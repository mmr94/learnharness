# Contrôles natifs iOS et PWA

État au 29 novembre 2026. Ce complément décrit les observations Appium des compilations intermédiaires jusqu’à V4. Le bilan de livraison et le statut de la compilation finale restent dans [MOBILE_VALIDATION.md](MOBILE_VALIDATION.md). La procédure d’installation appartient à [MOBILE_QA_SETUP.md](MOBILE_QA_SETUP.md).

## Environnement et portée

- Xcode 27.2 ; simulateur dédié iPhone 17, runtime iOS 27.0 déjà disponible. Aucun runtime supplémentaire téléchargé.
- Appium 4.0.2, XCUITest 13.8.4 ; serveur lié à `127.0.0.1` uniquement. Aucun mode de sécurité élargi ni accès complet au disque accordé.
- Profil synthétique local : 50 sessions, leçon longue, question en attente, fiche et cartes enregistrées, fournisseur de test sans clé sur loopback. Aucun compte personnel, appel à une IA réelle ou envoi de réponse au quiz.
- Aucun iPhone physique joignable. Ces résultats sont ceux du simulateur, à confirmer sur le téléphone de l’utilisateur.

## Identifier réellement le contexte installé

La PWA a été ajoutée depuis le menu de partage Safari, avec **Ouvrir comme app web** activé, puis lancée par son icône depuis l’écran d’accueil dans une session Appium native distincte de la session Safari initiale.

| Contrôle | Safari en onglet | PWA installée |
| --- | --- | --- |
| `navigator.standalone` | `false` | `true` |
| `display-mode: standalone` | `false` | `true` |
| Application au premier plan | `com.apple.mobilesafari` | `com.apple.webapp` |
| Viewport portrait, clavier fermé | 402 × 714 | 402 × 812 |
| Viewport portrait, clavier ouvert | 402 × 411 | 402 × 443 |

Le debugger peut présenter la PWA sous `com.apple.SafariViewService`. Le bundle seul ne suffit pas : rapprocher l’URL locale, l’identité au premier plan, le lancement par l’icône et le signal `standalone`. Ne pas appeler une session `browserName: Safari` une preuve de PWA installée.

## Résultats du build intermédiaire

| Parcours natif | Observation |
| --- | --- |
| Navigation PWA et clavier | Après correction, le tiroir suit la hauteur visible de 443 px, contre 812 px avant. Le bouton Réglages est réellement touché avec le clavier encore ouvert. Recherche et fermeture ont des cibles de 44 px. |
| Menu des modèles PWA | Le menu ancien sortait à gauche (`x = -247`). Après correction, il reste dans l’écran, sa recherche utilise 16 px et les quatre choix sont visibles et atteignables. |
| Rappels PWA | Général est atteint par glissement horizontal ; le corps du dialogue défile au doigt. Le champ Fuseau horaire est focalisé avec le clavier, Fermer et Enregistrer restent visibles. Aucune planification ni permission modifiée. |
| Conversation complémentaire PWA | Un brouillon de 323 caractères saisi nativement défile dans le champ. Fermer et Envoyer sont visibles et leurs zones de contact sont confirmées ; aucun envoi. |
| Statistiques PWA | Toucher la bulle ferme naturellement le clavier dans ce parcours. La liste interne défile au doigt jusqu’à la dernière ligne. Cela ne constitue pas une validation native du panneau avec clavier conservé. |
| Schémas PWA | TikZ, CircuitikZ et PGFPlots sont rendus. Un glissement natif horizontal passe le grand TikZ à `scrollLeft = 386` ; le document reste à 402 px. |
| Dessin Safari et PWA | L’appel inconditionnel à `isContextLost` échouait sur iOS. Après correction, ouverture sans alerte, trait au doigt, une annulation et Main passent dans les deux contextes. Main déplace la référence de 48 × 32 px sans ajouter d’encre ni d’entrée Undo. Outils et fermeture : 44 px. |
| Rotation du dessin | Les outils restent accessibles en portrait et paysage. La référence change de cadrage ; un trait peut sortir du raster visible en paysage, puis revenir intact en portrait. Un contrôle PWA retrouve exactement 1 774 pixels alpha au retour. Ne pas confondre cadrage et perte de données. |
| Retour du dessin | Fermer puis un glissement vertical font de nouveau défiler la leçon ; aucun verrou de scroll persistant observé. |
| Reprise PWA | Home puis icône LearnHarness reprennent le cours, avec le défilement horizontal du schéma conservé. |
| Révision PWA | Trois minutes → révélation → une notation synthétique Bien → pause → reprise → fin passent par taps natifs, sans IA. |
| Fiche longue PWA | Le dernier champ est atteint par glissements natifs. Après saisie, le bouton Enregistrer est atteint sous clavier ; le statut « Modifications enregistrées. » et la version 2 sont vérifiés. L’historique ouvre ensuite la version 1 sans le nouveau marqueur synthétique. |

## Premier focus du quiz : reproduction et expériences

Sur le build intermédiaire, toucher la réponse vide provoque un déplacement WebKit du viewport : `offsetTop = 369` en PWA, `303` dans Safari, à échelle 1 et avec un champ à 16 px. La coque suit déjà la hauteur réduite, mais reste dans le flux déplacé. Les captures stabilisées et les cadres XCTest confirment un champ initialement masqué. Saisir un premier caractère le remet à l’écran ; ce n’est donc pas une impossibilité de saisir.

Les expériences suivantes ont été effectuées uniquement dans le DOM du profil synthétique. Styles et écouteurs ont été restaurés exactement après chaque série ; aucun `scrollTo`, constante de compensation ou modification source par l’agent iOS.

| Expérience avant focus | Résultat |
| --- | --- |
| `body` : `min-height: 0` | Le déplacement persiste. |
| `body` : hauteur visible et `overflow: hidden` | Le déplacement persiste. |
| Coque fixe, `top: 0` | Le déplacement persiste. |
| `scrollIntoView({block: 'nearest'})` conditionnel, une fois | Récupère le champ, mais laisse la navigation hors du cadre. |
| Coque fixe dont `top` suit `visualViewport.offsetTop` sur resize/scroll à échelle 1 | Corrige le premier focus vide dans Safari et dans la PWA : navigation, réponse et Envoyer restent dans le cadre, avant tout caractère. |

Le dernier candidat a aussi été exercé avec un vrai menu de modèle et son clavier à origine non nulle (`offsetTop = 288`) : les quatre choix et le champ de recherche restent visibles. Le zoom natif atteint une échelle de 1,2127, puis revient à 1 par un pincement à deux doigts ; le contrôle n’invente pas une réduction de hauteur à partir du zoom.

**Ces expériences étaient privées.** Les contrôles compilés ultérieurs sont consignés ci-dessous, sans aucun style ou écouteur QA restant. Leur succès reste limité aux parcours réellement exécutés.

Autre cas distinct reproduit avant le fallback : en paysage avec clavier, la PWA ne dispose que de 154 px visibles. Le bloc du quiz dépassait ce budget ; la réponse et Envoyer passaient sous le clavier. Les cadres XCTest `visible=true` ne suffisent pas à réfuter cette occlusion.

## Contrôles compilés V2

- Premier focus vide corrigé dans Safari et dans la PWA, sans override : coque dans le cadre, navigation, réponse et Envoyer visibles avant toute frappe. La propriété calculée suit l’origine réelle, tandis que le style inline reste absent et l’écouteur QA inexistant.
- Menu de modèles avec recherche et clavier Safari, origine non nulle : champ et quatre choix visibles ; captures relues.
- Paysage PWA, clavier et 154 px visibles : le nouveau dock de 94 px défile au doigt. À `scrollTop = 122`, réponse et Envoyer tiennent entre 61,8 et 149,8 px ; la frappe native reste visible. En bas du dock, Stats est atteint puis touché ; son ouverture ferme naturellement le clavier.
- Régression encore présente dans cette compilation : ouvrir le tiroir depuis le quiz déjà focalisé conserve l’origine 369, mais place la frame portaled à `y = -369`. La recherche et Fermer sont masqués. L’ajout privé des seules propriétés `top: var(--lh-mobile-top,0px)` et `bottom: auto` remet le tiroir dans le cadre. Toucher Réglages ensuite ferme naturellement le clavier et affiche correctement Settings ; aucune modification supplémentaire de ce dialogue n’est justifiée par ce parcours.

## Contrôles compilés V3

- PWA, premier focus vide du quiz : coque à `y = 0`, viewport de 443 px et origine 369, sans override QA. La navigation, le champ et Envoyer restent dans le cadre avant tout caractère.
- Depuis ce même état, ouvrir le tiroir sans fermer le clavier conserve l’origine 369 et place désormais le tiroir entre 0 et 443 px. Fermer, recherche et Réglages sont visibles ; le tap natif sur Réglages ferme naturellement le clavier puis affiche le dialogue dans son cadre de 812 px.
- Safari passe aussi cette chaîne : premier focus vide à 411 px visibles et origine 303, coque et tiroir à `y = 0`, recherche et Réglages visibles avec le clavier ; le tap Réglages ferme naturellement le clavier et retrouve son cadre de 714 px. Les captures stabilisées ont été relues.
- Lecture PWA portrait par vrais gestes : le défilement passe de 4 247 à 1 974 px, le dock se replie et Revenir en bas apparaît. Ouvrir puis fermer Stats par taps natifs garde exactement 1 974 px, le brouillon du quiz et l’ancre native « Étape 6 — Comparer les points du circuit » à `y = 202`, hauteur 69 px. Aucun événement `wheel` synthétique n’est utilisé.
- Side depuis une entrée visible en lecture hors suivi : avant et après ouverture/fermeture, défilement à 4 112 px et ancre « Que compare une tension ? » à `y = 209`, hauteur 25 px. Son brouillon de 151 caractères revient intact à la réouverture ; celui du quiz est aussi conservé. Le tap natif Revenir en bas retrouve le bas à 1 px près et déplie le dock. Ce parcours n’évalue pas le composer après soumission d’un quiz.
- Practice, premier focus vide : défaut encore présent au moment de cette note. Au repos, le viewport du dock mesure 648 px et l’énoncé est plafonné à 458,6 px. Après focus et stabilisation du clavier, le viewport mesure 279 px, son contenu 1 405 px et son `scrollTop` reste à 0 ; l’énoncé occupe 1 216 px. L’éditeur se trouve à `y = 1 339,3` et Envoyer à `y = 1 407,3`. Cadres natifs et capture confirment leur masquage. Une première frappe les récupère. En paysage, des glissements natifs internes permettent aussi d’atteindre Envoyer, sans soumission ; cela ne résout pas le premier focus.
- Le même défaut Practice est reproduit dans Safari, sans prototype : au premier focus vide, dock de 247 px, contenu de 1 371 px et défilement interne nul ; après frappe native de « QA iOS » sans Entrée, le défilement passe à 1 124 px, le champ retrouve `y = 215,3..279,3` et Envoyer `283,3..327,3`. Captures avant et après relues.
- Paysage PWA sans clavier : viewport 874 × 402, échelle 1, offsets nuls ; les insets fournis par WebKit sont 62 px à gauche et à droite, 20 px en bas. Après glissements natifs, les paragraphes visibles s’étendent de `x = 24` à `850`. La capture Simulator ne montre pas le masque matériel de l’encoche : vérifier l’occlusion éventuelle sur l’iPhone physique avant de conclure sur ce point.

Un prototype privé de défilement interne remet le champ Practice vide et Envoyer dans le cadre, sans changer les styles, le focus, la frappe ou le scroll global. Après stabilisation, le champ est entre 212,6 et 276,6 px, Envoyer entre 280,6 et 324,6 px ; `window.scrollY` reste 369. Sa contre-épreuve compilée figure dans la section V4 ci-dessous.

Un autre prototype privé respecte les insets latéraux déclarés, à 874 × 402 sans clavier : un `padding-inline` fondé sur `env(safe-area-inset-left/right)` conserve le fond sur toute la largeur et place les paragraphes à `86..788`, la navigation à `74..118` et les extensions à `764..800`. Le tiroir portaled reçoit séparément son origine et sa largeur maximale dans ces mêmes bornes. Au retour portrait, les insets latéraux sont nuls et les positions d’origine reviennent. Tous les styles inline sont ensuite restaurés à leur valeur exacte (`null`) ; ce prototype ne vaut pas contrôle d’une compilation ultérieure ni preuve d’une occlusion matérielle.

## Contrôles compilés V4

- Premier focus Practice vide corrigé dans les deux contextes, avant toute frappe et sans override : Safari, viewport 411 px, champ `222..286`, Envoyer `290..334` ; PWA, viewport 443 px, champ `254..318`, Envoyer `322..366`. Les captures stabilisées et les cadres natifs sont concordants.
- Le brouillon « QA iOS » est conservé pendant la lecture par gestes et le retour à la saisie. En PWA paysage, 154 px visibles : un glissement interne passe le bloc de 743 à 802 px et atteint Envoyer à `99,3..143,3`, au-dessus du clavier. Le retour portrait retrouve champ et bouton avec la saisie intacte ; aucune soumission.
- Safe areas compilées : PWA 874 × 402 sans clavier, fond pleine largeur, padding latéral de 62 px ; paragraphes `86..788`, navigation `74..118`, extensions `764..800`, tiroir `62..350`, hauteur 402 px. Retour portrait 402 × 812 : insets latéraux et padding nuls, tiroir `0..288`. Styles inline absents et aucun écouteur QA. Ces captures ont été relues.
- Limite Safari paysage : barre d’adresse déployée et clavier peuvent ne laisser que 58 px, puis environ 90 px lors d’une reprise. Le header de 60 px occupe alors le cadre et la saisie n’est pas utilisable dans cet état. Done natif retrouve 338 px ; cinq glissements internes récupèrent Envoyer à `220,6..264,6` (XCTest `284..329`), avec le brouillon intact. Ce rétablissement final est mesuré par DOM/XCTest ; sa capture est conservée pour revue séparée. Aucun style, focus JavaScript ou défilement JavaScript n’est utilisé.

Le déclencheur Extensions mesure 36 × 44 px dans V4. Sur le paquet de référence, le DOM du contexte PWA indique 44 × 44 px. La dernière tentative de capture native a échoué dans Appium.

## Preuves et limites

Les métriques, captures PNG et scripts de transport sont privés, dans `/private/tmp/learnharness-mobile-qa-ios`, hors Git. Les captures ont été relues visuellement. Une preuve associe l’identité du contexte, le viewport complet (`height`, `width`, `offsetTop`, `offsetLeft`, `scale`), les cadres DOM, les cadres XCTest et l’interaction native. Une capture prise pendant l’animation du clavier ne vaut pas un état stabilisé.

Le bouton Copier du code a été touché nativement avec une cible de 44 px ; la lecture système du presse-papiers via WDA n’a pas été concluante, donc l’intégrité du texte copié sur iOS reste non vérifiée.

Les essais sur iPhone physique, VoiceOver et les notifications push réelles restent à faire. Le simulateur QA créé pour la campagne (`4418A764…`) et le WebDriverAgent QA ont été retirés. Les preuves privées et les runtimes préexistants sont conservés. [État de la livraison](MOBILE_VALIDATION.md)
