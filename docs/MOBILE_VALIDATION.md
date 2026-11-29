# Validation de l’interface web mobile

Vérification du 29 novembre 2026, sur la branche personnelle. Les éléments ci-dessous distinguent les contrôles exécutés des vérifications qui nécessitent encore un appareil ou un fournisseur IA.

## Retour utilisateur à traiter — PWA iPhone

L’utilisateur signale que la PWA ajoutée à l’écran d’accueil de son iPhone n’est pas assez responsive et ergonomique. Il n’a pas testé Safari en onglet ni Android ; le défaut pourrait dépasser le mode installé, sans cause ni portée déterminées à ce stade.

Les observations à 390/768/1 280 px ci-dessous restent les résultats des scénarios exécutés. Elles ne valent pas validation complète de l’ergonomie mobile. La recherche d’outils de QA est en cours ; aucune UI ni nouvelle suite n’a été modifiée en réponse à ce signalement.

Validation à compléter : reproduire le retour en mode installé, identifier les écrans et interactions concernés avec l’utilisateur, puis vérifier leur portée dans Safari en onglet et sur Android. Aucun résultat ni cause n’est présumé avant cette reproduction.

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

- L’équipe n’a utilisé aucun iPhone ou téléphone Android physique pour les contrôles documentés ci-dessous. Le retour de l’utilisateur sur sa PWA iPhone est consigné ci-dessus. Le comportement précis de Safari, du clavier virtuel natif, des zones sûres matérielles et de l’ajout à l’écran d’accueil reste à confirmer sur appareil.
- Les leçons et quiz réellement générés par un fournisseur connecté, notamment les contenus très longs, n’ont pas été générés pendant cette vérification mobile. Les tests de rendu et de contrat couvrent leurs composants, sans prouver la qualité pédagogique d’une génération réelle.
- La présence du manifeste et des instructions permet l’installation lorsque le navigateur la propose ; elle ne fournit pas un mode tuteur hors ligne. Aucun cache de conversations ou de clés n’a été ajouté.
- Le déploiement HTTPS et son authentification doivent être vérifiés à leur propre URL. Le viewport local ne prouve pas la sécurité de l’accès distant.
