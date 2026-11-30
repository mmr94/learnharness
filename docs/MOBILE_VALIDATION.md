# Validation de l’interface web mobile

Le retour utilisateur concerne l’ergonomie de la PWA installée sur son iPhone. L’audit a reproduit des défauts de mise en page et de saisie sur simulateur iOS et émulateur Android. La recette sur téléphone physique reste à faire.

## Paquet compilé et contrôles locaux

Le paquet de référence est compilé depuis la source immuable `8acb3fb1a09e5f0745d25a1ff92e0f104307ac92`. La fixture isolée contient 50 sessions, une leçon native, Practice, un checkpoint, une fiche, une révision et trois plugins. Elle emploie un fournisseur simulé sans clé sur loopback.

| Contrôle | Résultat |
| --- | --- |
| Build standalone et curation du paquet | Réussis |
| Suite Node | 6 009 tests, 6 007 réussis, 2 ignorés, 0 échec |
| Typecheck | Réussi |
| Lint | 0 erreur, 1 avertissement hérité |
| Audit UI strict | 0 blocage |
| Suites d’exploitation | 205 tests, 191 réussis, 14 ignorés liés à GNU |
| Matrice Playwright du paquet de référence | 189 cas, 178 réussis, 11 ignorés, 0 échec, 7,8 min |
| axe du paquet de référence | 72 analyses, 0 violation confirmée toutes sévérités confondues, 90 constats `incomplete` à vérifier manuellement |

Les 11 cas ignorés dépendent de la plateforme, dont deux contrôles de zones sûres via CDP ignorés sous WebKit.

Le bilan historique v1 contient **174 cas, 128 réussis, 41 échoués et 5 ignorés**. Des prérequis du harnais ont ensuite été corrigés, notamment pour Safari, le viewport visuel et les dimensions fractionnaires. La mesure axe intermédiaire V3 couvre six groupes réussis et 72 états, avec zéro violation confirmée et des résultats `incomplete` consignés à part. La suite Node intermédiaire totalisait 6 002 tests, dont 6 000 réussis et deux ignorés. Le harnais de lecture intermédiaire compte 12 réussites. Chromium exerce une vraie molette et WebKit prépare l’état de lecture par une mise en place géométrique synthétique. Les vrais glissements ont été exercés via Appium.

L’outillage de cette campagne associe Playwright 1.65.1, axe 4.14.1, Appium 4.0.2, XCUITest 13.8.4 et UiAutomator2 10.4.1. Les diagnostics Appium ne signalent aucun prérequis obligatoire manquant. [Préparation du banc de test](MOBILE_QA_SETUP.md)

## Contrôles natifs

| Parcours | Résultat observé |
| --- | --- |
| Safari sur simulateur iPhone 17, iOS 27, et PWA lancée depuis son icône | Practice vide, premier focus avant la frappe à 411 px dans Safari et 443 px en PWA. En PWA paysage, un glissement atteint Envoyer avec 154 px visibles. Brouillon conservé sans envoi. |
| Zones sûres de la PWA iOS V4 | Marges latérales `env()` de 62 px appliquées en paysage et nulles au retour portrait. |
| PWA Chrome 133 sur émulateur Android 16/API 36 | Practice avec Gboard en portrait à 527 px puis en paysage à 122 px. Champ et actions atteints successivement par glissements, brouillon conservé sans envoi. |
| Dessin et lecture | Pans natifs avec l’outil Main et stabilité du PNG vérifiée. En lecture, les glissements Appium et les taps sur Stats, Side et Revenir en bas préservent les ancres et brouillons contrôlés. |
| Déclencheur Extensions du paquet de référence | 44 × 44 px mesurés dans le DOM du contexte PWA. La dernière tentative de capture native Appium a échoué. |

Dans Safari paysage, le clavier et la barre d’adresse déployée peuvent laisser 58 px visibles. La saisie est alors masquée. Le bouton natif Done puis les glissements internes redonnent accès au champ et à Envoyer avec le brouillon intact. [Détails iOS](IOS_PWA_QA.md) · [Détails Android](ANDROID_MOBILE_QA.md)

## Périmètre des corrections et limites

Les corrections bornent les menus, tiroirs, plugins, fiches et dialogues au viewport visuel, ajustent les conversations complémentaires et les statistiques, et généralisent les cibles tactiles aux commandes concernées. Le dessin Safari tolère l’absence de `isContextLost`. La commande Copier dispose d’une marge de visibilité. L’arborescence et les libellés bénéficient des corrections clavier et tactiles, et les éléments `main` imbriqués sont retirés. Les contrastes Ivory/Latte, les quatre encres Shiki et le masquage de l’indication de recherche sur mobile ont été approuvés.

La politique Tab upstream est conservée. Les contrôles axe couvrent les états automatisés. Le téléphone physique, VoiceOver, TalkBack et les notifications push réelles restent à tester. La référence du dessin reste fixe à 670 px et se déplace avec Main. La version auditée le 29 novembre utilise une table Flashcards de **40 rem** sur mobile.

## Livraison et nettoyage

La version `20261129-mobile-audit-final` est déployée. La transaction est confirmée `COMMITTED`. L’image applicative `aee4341af5fd` (412 109 725 octets) correspond à la source du paquet de référence. L’application et la passerelle `17a050580426` (`20261129-origin-hotfix`) sont saines, les trois unités sont actives et les verrous libérés. Les données et un point de restauration cohérent pris après OAuth sont conservés.

Le wrapper strict a refusé de lancer le build avec `INCOMPLETE_IMAGE_GRAPH`, car un parent manquait dans l’inventaire Docker. Le refus concernait cet inventaire. L’image a ensuite été construite depuis le même export Git vérifié, avec l’étiquette de révision `8acb3fb1a09e5f0745d25a1ff92e0f104307ac92`, via une procédure simple et bornée consignée dans un reçu distinct. Ce build a conservé le garde et les images existantes sans nettoyage, purge ni réétiquetage. Les preuves complètes restent privées.

Deux contrôles indépendants Node/HTTPS passent. ChatGPT est connecté et autorisé pour un compte, sans demande en attente ni erreur. Aucun appel IA ni changement de réglage n’a été effectué pour ce contrôle. Le smoke WebKit de production mesure un document de 390 px et un bouton de navigation de 44 × 44 px, ouvre et ferme le tiroir et relève zéro erreur de page. La recherche a été exercée dans la matrice locale. La recette sur téléphone physique reste ouverte.

Les processus Appium ont été arrêtés. Le simulateur QA créé pour la campagne (`4418A764…`), le disque de l’AVD QA, WebDriverAgent QA et le cache npm temporaire ont été retirés. Les outils, SDK, runtimes préexistants et preuves privées sont conservés. L’espace libre est passé d’environ 17 à 23 Gio.

## Avenant du 30 novembre

La table des paquets Flashcards sur mobile a désormais une largeur minimale de 51 rem, avec 192 px minimum pour le nom et un défilement horizontal des trois colonnes. La présentation sur ordinateur est conservée.

Sur le profil iPhone SE de Playwright, le début du toucher sur le libellé d’une case faisait défiler la ligne avant la sélection. L’arbre met désormais la ligne en évidence et laisse le navigateur activer la case sans déplacer la ligne pendant le toucher. Le test touche le bord du libellé, hors du pictogramme, et vérifie un seul événement de changement ainsi qu’une cible d’au moins 44 px. Il contrôle aussi la largeur minimale des noms et l’absence de débordement horizontal de la page.

Les tests valident l’expiration après 365 jours sans activité, le renouvellement à l’usage avec des écritures espacées d’au moins un jour et le maintien des révocations. Les cookies restent limités à leur hôte. L’origine personnelle ne peut donc pas renouveler le cookie du portail.

La révision `be6eb829e2ed8c1c8ac879685707340b5d62b894` passe la compilation et l’assemblage standalone. Les 12 scénarios Playwright Flashcards passent en français et en anglais sur WebKit (iPhone 13 et iPhone SE 3e génération) et Chromium (Pixel 7). La suite Node compte 6 013 tests, dont 6 011 réussis et deux ignorés, sans échec. Le contrôle TypeScript passe et le lint relève un avertissement hérité. Les essais sur téléphone physique restent à faire.

La livraison `20261130-sessions-flashcards` est confirmée `COMMITTED`. L’application `0e17c64d0c11` et la passerelle `5acaffbea308` sont saines. Les deux contrôles HTTPS de production passent. La même session de test, créée sous la politique de 12 heures, reste utilisable après le déploiement et reçoit un cookie valable 365 jours sans reconnexion. Le cookie est limité à son hôte et porte les attributs `Secure`, `HttpOnly` et `SameSite=Lax`. ChatGPT demeure connecté avec l’usage du plan actif. Les données et le point de retour ont été préservés.

## Historique — contrôles antérieurs à cet audit

Les sections suivantes conservent les vérifications initiales du 29 novembre 2026. Leurs résultats restent limités aux scénarios exécutés.

## Modifications

- Sous **928 px**, la navigation du navigateur devient un tiroir superposé. Elle utilise le `HostDialog` existant : autorité de focus, masquage du reste de la page, fermeture par Échap, fond assombri et restauration du focus. La préférence d’ouverture du bureau reste indépendante de l’ouverture temporaire mobile.
- Le tiroir se ferme lors d’une navigation, y compris en sélectionnant à nouveau l’accueil ou une session. La recherche locale dispose d’un bouton d’effacement qui remet le focus dans le champ.
- Les réglages utilisent des rubriques horizontales défilantes sur petit écran et un contenu vertical distinct. Les champs, commandes principales et choix des quiz disposent de cibles tactiles adaptées. Le réglage de langue et les instructions d’installation restent accessibles dans **Général**.
- Le compositeur tient compte des zones sûres et de `visualViewport.height` lorsque le clavier réduit la zone visible, sans détourner le zoom tactile. Les conversations complémentaires couvrent la zone de lecture sur téléphone au lieu de prendre une colonne étroite à côté.
- Les commandes du graphe peuvent passer sur une seconde ligne lorsqu’elles ne tiennent plus. Le texte français ne déborde plus hors de l’écran d’accueil à 390 px.
- Le focus clavier redevient visible. La réduction des animations est respectée pour le tiroir et les réglages. Les champs de réponse ignorent les frappes de composition IME avant d’interpréter Entrée comme un envoi.
- Les libellés et états des composants concernés utilisent le catalogue commun. Les titres des sessions, les réponses et les propositions produites par les modèles ne sont pas traduits automatiquement.

## Contrôles exécutés

Navigateur Chrome réel, piloté par CUA avec un viewport émulé, sur `http://localhost:3000`. Les captures ont été examinées pendant les vérifications.

| Format | Résultat observé |
| --- | --- |
| 390 × 844 | Accueil et compositeur utilisables ; largeur du document égale à 390 px ; aucun bouton visible hors du viewport après correction de la barre du graphe. |
| 390 × 844, tiroir ouvert | Navigation pleine hauteur avec fond assombri ; contenu de la page absent de l’arbre accessible du dialogue ; recherche au premier plan. |
| 390 × 844, fermeture clavier | Échap depuis la recherche ferme le tiroir ; aucun dialogue restant ; focus rendu au bouton « Ouvrir la navigation ». |
| 390 × 844, recherche | Une chaîne sans correspondance affiche l’état vide traduit ; le bouton X efface la recherche, restaure la liste et garde le focus dans le champ. |
| 390 × 844, réglages | Rubriques horizontales, Général lisible, sélection Français → English → Français appliquée aux libellés sans quitter l’écran ; instructions d’installation présentes. |
| 768 × 1024 | Navigation repliée en tiroir, lecture et compositeur conservent toute la largeur disponible. |
| 1280 × 900 | Navigation de bureau restaurée ; largeur du document égale à 1280 px ; identité visuelle et structure de l’accueil conservées. |

Le viewport de test a été réinitialisé après chaque séquence. Aucun appel à un modèle facturé n’a été nécessaire pour ces contrôles.

## Régressions automatisées

Commande exécutée avec Node 26.13.1 :

```sh
node --import tsx --test \
  tests/mobile-responsive.test.tsx \
  tests/render-sidebar.test.tsx \
  tests/host-dialog.test.tsx \
  tests/render-practice-surface.test.tsx \
  tests/render-settings.test.tsx
```

Résultat : **74 tests réussis, 0 échec**. Le nouveau test vérifie les transitions téléphone/bureau, la conservation de la préférence de navigation et le retrait des écouteurs. Les autres suites vérifient les contrats déjà présents de dialogue, de liste de sessions, d’entraînement et de réglages.

L’agent responsable de Drawing Pad rapporte séparément **108 tests du paquet et 70 groupes de contrôles Chrome réussis**, dont de véritables événements tactiles CDP : dessin au doigt, export PNG, annulation, outil Main/déplacement et régression souris/stylet. Ces résultats ne constituent pas une validation sur iPhone physique.

Le typage des fichiers mobiles a été contrôlé. La vérification globale finale, après réinstallation commune des dépendances et intégration des autres agents, est consignée dans les résultats de validation de l’installation.

## Limites de cette validation

- L’équipe n’a utilisé aucun iPhone ou téléphone Android physique pour les contrôles documentés ici. Le retour de l’utilisateur sur sa PWA iPhone est consigné ci-dessus. Le comportement matériel, notamment les zones sûres de l’encoche, reste à confirmer sur appareil.
- Les leçons et quiz réellement générés par un fournisseur connecté, notamment les contenus très longs, n’ont pas été générés pendant cette vérification mobile. Les tests de rendu et de contrat couvrent leurs composants, sans prouver la qualité pédagogique d’une génération réelle.
- La présence du manifeste et des instructions permet l’installation lorsque le navigateur la propose ; elle ne fournit pas un mode tuteur hors ligne. Aucun cache de conversations ou de clés n’a été ajouté.
- Le déploiement HTTPS et son authentification doivent être vérifiés à leur propre URL. Le viewport local ne prouve pas la sécurité de l’accès distant.
