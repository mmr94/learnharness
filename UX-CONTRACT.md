# Contrat d’expérience — fork personnel LearnHarness

Le contexte visuel et les tokens sont dans [DESIGN.md](DESIGN.md). Les contrats de session, de questions et de plugins upstream restent l’autorité sur les données et les transitions.

## Propriétaires partagés

| Capacité | Propriétaire | Source de vérité | Variantes | Vérification |
| --- | --- | --- | --- | --- |
| Navigation | SidebarProvider / TopBar | route Next et préférence desktop | desktop / tiroir mobile | navigateur, Escape, retour focus |
| Dialog | HostDialog / InteractionLayersProvider | pile des interactions | réglages / confirmation / navigation | tests interaction et parcours clavier |
| Hôte des réglages | `settings-dialog-provider`, feuille `settings-context` | contexte singleton et ordre d’écriture conservés durant la vie de l’application | fermé / ouvert / navigation vers une rubrique | chargement différé avec SSR, fermeture d’une couche et réponses concurrentes |
| Select/Listbox | MenuShell + model-menu ; LanguageSetting | sélection enregistrée / contexte de langue | menus de modèles authored ; langue native OS | popup et sélection clavier |
| Form | settings/controls, contrat input-events | réponse canonique du serveur | réglages / réponse / exercice | erreur, reprise, soumission unique |
| Recherche de fiches | `StudyLibrary`, `Input` et `StudyButton` | filtres de l’URL et réponse paginée | saisie / soumission / effacement | composition IME, remise à zéro de la page et focus rendu au champ |
| Scrollbar | globals.css + OverlayScrollArea | géométrie du conteneur existant | contenu, menu, conversation | débordement mobile et desktop |
| CRUD | routes natives chats/graph/plugins | enregistrements persistés du serveur | enseignement / pratique | tests upstream et reprise |
| Feedback | état d’erreur local et composants d’état existants | résultat réellement enregistré | erreur inline / progression | pas de succès inventé |
| Locale | LocaleProvider / lib/i18n.ts | cookie lh-locale par navigateur | fr / en | SSR, bascule, labels et ARIA |
| Fiches | contrats Study, store et pages `/study` | sources natives scellées, révisions et versions serveur | bibliothèque / lecture / édition / archive réversible | CAS, provenance, brouillons et états de génération |
| Révision courte | service Study Review et adaptateur Flashcards | reçus natifs et échéances FSRS | 3/5/10 minutes, pause/reprise | budget, notation incertaine et redémarrage |
| Rappels | service de rappels, `RemindersSection`, client Push | préférences et enrôlement du profil/appareil | navigateur compatible / refus / indisponibilité | accord explicite, désabonnement et isolation |

Les listes de fiches et d’historique sont paginées. Les tableaux et leurs sélections existants restent gouvernés par leurs contrats de graphe/plugin ; aucun système de toasts concurrent n’est ajouté. Les contrats de données sont détaillés dans [docs/STUDY_CONTRACT.md](docs/STUDY_CONTRACT.md), en complément des besoins de la [roadmap](docs/ROADMAP_PERSONNALISATION.md).

Les nouveaux formulaires de fiches et de rappels utilisent `noValidate` : leurs erreurs traduites restent dans l’application, associées au champ concerné, sans bulle de validation navigateur. Le type natif d’un champ conserve néanmoins son clavier et son picker. L’effacement de recherche est un bouton nommé, remet la pagination au début et rend le focus au champ ; une composition IME en cours n’est pas soumise.

## Navigation et actions

- Une nouvelle session reste un brouillon jusqu’à l’envoi natif ; configurer un fournisseur ne doit pas envoyer le brouillon.
- Ouvrir une conversation existante réutilise son identifiant et son historique.
- Sur mobile, la navigation se ferme après changement de route ; elle ne détruit pas la session en cours.
- Une fenêtre reçoit le focus, bloque l’arrière-plan, ferme uniquement la couche admissible avec Escape et rend le focus à un contrôle encore présent.
- Changer de langue n’est ni une navigation ni une réinitialisation : réponses en cours, texte, sélection, sessions et références des outils restent intacts.
- Les liens Fiches pratiques et Révision rapide utilisent les routes hôtes et ferment le tiroir mobile par la même autorité que les sessions. Une fiche imbriquée conserve l’état actif de sa bibliothèque.
- Le compagnon de fiches d’une session réutilise `Collapsible` : il reste non modal et fermé au départ. Son contenu n’est pas monté lorsqu’il est replié ; ouvrir la conversation ne déclenche donc pas de lecture Study ou de génération par ce compagnon.
- Les réglages de fiches et de rappels restent dans Général, via le dialogue existant. Choisir les modèles ou les permissions fournisseur ouvre les rubriques existantes sans créer une seconde page de réglages.
- Les rappels possèdent un résumé dans Général et un formulaire `HostDialog` imbriqué. Quitter un brouillon modifié demande l’abandon ; désabonner un appareil demande une confirmation distincte. Les popups horaires et langue sont natifs, sans nouvelle autorité de fermeture dans l’application.

## Données et effets

Le serveur reste propriétaire des conversations et des tours ; fermer le navigateur n’annule pas automatiquement un tour. Un refus ou une panne conserve les brouillons. Une tentative dont le résultat est incertain se réconcilie avec l’enregistrement canonique avant de renvoyer une mutation.

Les confirmations de suppression nomment la conséquence et gardent les cases destructives supplémentaires décochées par défaut. Les modifications mobile/i18n ne changent ni ces valeurs ni la portée de suppression.

## Fiches, révisions et rappels

- Une source de fiche est reconstruite côté serveur depuis les messages natifs du compte. Une étape abordée n’est pas une preuve de réussite ; les identifiants de message et la version des sources restent explicites.
- Un lien vers une preuve de question vise son message natif, même sans prose : sa première borne de session porte l’ancre. La première prose reste prioritaire lorsqu’elle existe ; les appels regroupés ou les identifiants d’outil répétés n’ajoutent pas d’ancres dupliquées.
- Lire une fiche ou commencer une révision ne lance pas de modèle. Une génération est une action distincte, avec état durable et modèle personnel. Activer l’automatisation demande une confirmation de son effet et de son coût possible ; cela ne connecte aucun fournisseur et n’accorde pas son consentement d’arrière-plan.
- Une édition utilise la révision attendue. Un conflit ou une panne conserve le brouillon ; une génération tardive ne remplace pas une édition. L’historique conserve le contenu original et sa provenance. L’archivage est réversible.
- Un réglage dont la sauvegarde est incertaine est relu avant une nouvelle mutation. L’interface affiche la valeur enregistrée et ne présente pas une intention comme un succès.
- Le budget d’une séance arrête la sélection du prochain élément. Il ne note jamais la carte courante, ne transforme pas une pause en échec et n’ajoute aucune pénalité au scheduler FSRS.
- Une note dont la réponse réseau est perdue se réconcilie avec son reçu natif. Une réponse n’est pas révélée avant l’action de l’apprenant ; une note n’est jamais inventée pour terminer la séance.
- Les notifications demandent un geste volontaire et restent facultatives. Un refus, une révocation ou une plateforme incompatible laisse les fiches et les révisions utilisables. Le créneau est choisi avant activation.
- Le texte d’un rappel reste générique et son clic ouvre `/review` dans l’origine du compte, puis recharge l’état actuel après authentification. « Accepté par le transport » ne signifie pas « affiché sur le téléphone » ni « révisé ».

## Langues et contenus

Français et anglais sont proposés ; français par défaut dans ce fork. Le choix suit l’appareil via le cookie non secret `lh-locale`, lu côté serveur pour la langue HTML initiale. Hors provider (fixtures/primitives), le rendu anglais existant reste le fallback.

Les traductions portent sur les contrôles, aides, états, ARIA et erreurs connus de l’application. Les contenus rédigés par l’apprenant, réponses du modèle, noms personnels, code et chemins restent inchangés. Un message inconnu reste lisible en anglais, sans le masquer. La langue d’interface n’est pas une réécriture rétroactive des cours.

## Connexion, hors ligne et sécurité

Les échecs réseau restent visibles et réessayables ; aucun mode hors ligne pédagogique n’est ajouté. L’installation à l’écran d’accueil est une amélioration navigateur. Les conversations et les réponses API ne sont pas placées dans un cache de service worker.

Le moteur upstream n’a pas de compte utilisateur : le fork hébergé conserve sa passerelle et ses profils isolés, documentés dans DEPLOYMENT. Aucun repli automatique vers une clé API payante. Les nouvelles autorisations de fournisseur et l’usage automatique respectent les contrôles upstream et le choix explicite de l’utilisateur. Le worker Push statique ne met en cache aucune donnée pédagogique.

## Validation

Tester les états vides, chargement, erreur, reprise et succès ; le chemin principal clavier ; un écran étroit ; les deux langues ; les noms longs ; un changement de langue avec brouillon non vide. Un test simulé à 390 px ne prouve pas le comportement de Safari iOS, du clavier virtuel ou d’une installation réelle.
