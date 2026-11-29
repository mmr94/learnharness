# Validation de l’interface web mobile

Rapport sur la branche personnelle. **Validation finale de cet audit en cours :** l’audit et les correctifs locaux sont en cours ; aucun bilan final de cet audit ni déploiement mobile n’est revendiqué. Les contrôles historiques, les observations natives actuelles et les validations restant à faire sont distingués ci-dessous.

## Retour utilisateur à traiter — PWA iPhone

L’utilisateur signale que la PWA ajoutée à l’écran d’accueil de son iPhone n’est pas assez responsive et ergonomique. Il n’a pas testé Safari en onglet ni Android ; le défaut pourrait dépasser le mode installé, sans cause ni portée déterminées à ce stade.

Les observations historiques à 390/768/1 280 px restent les résultats des scénarios exécutés. Elles ne valent pas validation complète de l’ergonomie mobile. L’outillage est maintenant installé et l’audit a reproduit des défauts sur les environnements natifs ci-dessous ; les correctifs restent en finition et à valider ensemble.

Validation à compléter : relier précisément le retour utilisateur aux défauts reproduits, exécuter la matrice complète de cet audit sur les versions compilées puis faire confirmer l’ergonomie sur son téléphone. Les observations sur simulateur/émulateur ne présument pas ce résultat physique.

## Audit actuel — validation finale de cet audit en cours

### Outillage, reproductibilité et fixture

Appium `4.0.2`, XCUITest `13.8.4` et UiAutomator2 `10.4.1` sont installés ; leurs diagnostics n’indiquent aucun prérequis obligatoire manquant. Playwright `1.65.1` et axe `4.14.1` sont des dépendances de développement à versions exactes. Les navigateurs utilisent le cache partagé standard. `npm ci`, `npm run plugins:setup` et le build standalone de la v1 ont été reproduits avec succès. La procédure appartient à [MOBILE_QA_SETUP.md](MOBILE_QA_SETUP.md).

La fixture utilise un profil isolé : 50 sessions, une leçon native, Practice, checkpoint, fiche, révision et trois plugins. Son fournisseur est simulé, sans clé, sur loopback ; aucun appel à un modèle IA réel n’est nécessaire à cet audit. Les résultats ne mesurent pas la qualité d’un cours généré.

### Environnements réellement exercés

| Environnement | Preuve acquise | Portée |
| --- | --- | --- |
| iOS 27, simulateur iPhone 17 | PWA installée, lancée depuis son icône, `standalone=true` | Véritable contexte installé du simulateur ; aucun iPhone physique. |
| Safari iOS sur simulateur | Session distincte du contexte PWA | Ne pas reporter automatiquement les résultats d’un contexte sur l’autre. |
| Android 16 / API 36, émulateur, Chrome 133 | PWA lancée comme `WebappActivity`, mode standalone | Contexte installé distinct d’un simple viewport de bureau. Voir [ANDROID_MOBILE_QA.md](ANDROID_MOBILE_QA.md). |
| Playwright | Trois profils distincts | Contrôles automatisés complémentaires ; résultats intermédiaires ci-dessous, comptes du dernier build encore attendus. |

Le déplacement avec l’outil Main du dessin a été exercé par interaction native et la stabilité du PNG vérifiée. La référence de largeur fixe 670 est initialement cadrée partiellement sur téléphone mais reste déplaçable : c’est le contrat actuel, sans ajout d’autozoom.

### Bilan v1 conservé

La collecte complète v1 contient **174 cas : 128 réussis, 41 échoués et 5 ignorés**. Elle n’est pas un bilan final vert. Une majorité des échecs analysés provenaient de prérequis de tests inexacts, notamment Safari, la réduction de `visualViewport` et les dimensions fractionnaires ; ces prérequis ont été corrigés. Des défauts natifs réels ont également été identifiés. Modifier le harnais ne démontre pas à lui seul que l’application corrigée passe : **la validation finale de cet audit reste en attente**.

### Contrôles intermédiaires communiqués — conclusion finale en attente

| Contrôle | Résultat communiqué | Limite de version et de preuve |
| --- | --- | --- |
| axe, paquet V3 | Six groupes sur six passent, 72 états, zéro violation confirmée | Résultats `incomplete` séparés ; pas une certification AA ni un bilan du dernier build. |
| Suite globale au cours de l’audit | 6 002 tests : 6 000 réussis, deux ignorés | Compte intermédiaire ; ne pas le présenter comme la suite du paquet final encore à construire. |
| Harnais de lecture | 12 cas sur 12 passent | Correction explicite du prérequis : vraie molette sous Chromium, mise en place géométrique synthétique sous WebKit ; les vrais swipes sont prouvés uniquement via Appium. |
| Practice vide, paquet natif V4 | Premier focus Safari 411 px / PWA 443 px ; PWA paysage 154 px ; brouillon conservé | Vérification des zones sûres encore en cours, matrice du dernier build non clôturée. |

Le dernier build est encore à venir pour vérifier notamment le déclencheur Extensions à 44 px. Les versions d’environnement sont détaillées ci-dessus ; le hash et les comptes exacts du paquet final seront ajoutés seulement après validation. Aucun statut de livraison mobile n’est déduit de ces résultats intermédiaires.

La largeur de Flashcards reste à **40 rem**. Un élargissement à 51 rem est proposé et attend le choix de l’utilisateur ; il n’est ni appliqué ni présenté comme un correctif. La lisibilité à la largeur conservée reste à confirmer dans la recette concernée.

### Correctifs suivis pour cet audit, sans déclaration de livraison

Les modifications sources sont en finition et doivent être contrôlées sur le même paquet compilé : menu du shell maintenu dans la zone visible ; cibles de 44 px ; hauteurs des tiroirs, plugins, fiches et dialogues bornées au viewport visuel ; dimensions de la conversation complémentaire ajustées et statistiques plafonnées. Le dessin Safari traite `isContextLost` comme facultatif. La commande Copier reste visible avec une marge évitant le masquage, et les libellés/arborescences prennent en charge cibles de 44 px et clavier. Les éléments `main` imbriqués sont retirés.

Les contrastes Ivory/Latte et les quatre encres Shiki ont été approuvés par l’utilisateur, ainsi que le masquage de l’indication de recherche sur mobile. Ces décisions ne constituent pas encore une validation visuelle complète de cet audit.

Les contrôles intermédiaires sur le paquet natif V4 passent pour le premier focus dans Practice vide : hauteur visible de 411 px dans Safari iOS et 443 px en PWA, ainsi que le cas PWA paysage à 154 px, avec brouillon conservé. L’approche de focus utilise l’origine du viewport visuel à échelle 1, sans `scrollTo`. Les vérifications des zones sûres via `env()` sont encore en cours. Ces preuves ne clôturent pas la matrice du dernier build, notamment le déclencheur Extensions à 44 px.

La politique upstream de Tab cyclant entre les champs est conservée. Présence de `tabIndex` et résultats axe ne prouvent ni la navigation Tab native ni une conformité AA complète ; les résultats axe incomplets sont rapportés séparément des violations confirmées. Les contrôles communiqués ci-dessous sont intermédiaires ; les comptes finaux et le hash du paquet attendent la validation du responsable.

Le préflight distant est stable. Les deux scripts d’exploitation revus totalisent 203 tests (189 réussis, 14 ignorés liés à GNU) ; ils doivent conserver exactement la passerelle corrigée `17a050580426`. Ce contrôle opérationnel n’est pas une preuve de déploiement mobile : **aucune version mobile de cet audit n’est encore déployée**.

## Historique — contrôles antérieurs à cet audit

Les sections suivantes conservent les vérifications initiales du 29 novembre 2026. Leurs résultats ne remplacent pas la validation finale de cet audit.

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

- L’équipe n’a utilisé aucun iPhone ou téléphone Android physique pour les contrôles documentés ici. Le retour de l’utilisateur sur sa PWA iPhone est consigné ci-dessus. Le comportement précis de Safari, du clavier virtuel natif, des zones sûres matérielles et de l’ajout à l’écran d’accueil reste à confirmer sur appareil.
- Les leçons et quiz réellement générés par un fournisseur connecté, notamment les contenus très longs, n’ont pas été générés pendant cette vérification mobile. Les tests de rendu et de contrat couvrent leurs composants, sans prouver la qualité pédagogique d’une génération réelle.
- La présence du manifeste et des instructions permet l’installation lorsque le navigateur la propose ; elle ne fournit pas un mode tuteur hors ligne. Aucun cache de conversations ou de clés n’a été ajouté.
- Le déploiement HTTPS et son authentification doivent être vérifiés à leur propre URL. Le viewport local ne prouve pas la sécurité de l’accès distant.
