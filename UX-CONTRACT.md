# Contrat d’expérience — fork personnel LearnHarness

Le contexte visuel et les tokens sont dans [DESIGN.md](DESIGN.md). Les contrats de session, de questions et de plugins upstream restent l’autorité sur les données et les transitions.

## Propriétaires partagés

| Capacité | Propriétaire | Source de vérité | Variantes | Vérification |
| --- | --- | --- | --- | --- |
| Navigation | SidebarProvider / TopBar | route Next et préférence desktop | desktop / tiroir mobile | navigateur, Escape, retour focus |
| Dialog | HostDialog / InteractionLayersProvider | pile des interactions | réglages / confirmation / navigation | tests interaction et parcours clavier |
| Select/Listbox | MenuShell + model-menu ; LanguageSetting | sélection enregistrée / contexte de langue | menus de modèles authored ; langue native OS | popup et sélection clavier |
| Form | settings/controls, contrat input-events | réponse canonique du serveur | réglages / réponse / exercice | erreur, reprise, soumission unique |
| Scrollbar | globals.css + OverlayScrollArea | géométrie du conteneur existant | contenu, menu, conversation | débordement mobile et desktop |
| CRUD | routes natives chats/graph/plugins | enregistrements persistés du serveur | enseignement / pratique | tests upstream et reprise |
| Feedback | état d’erreur local et composants d’état existants | résultat réellement enregistré | erreur inline / progression | pas de succès inventé |
| Locale | LocaleProvider / lib/i18n.ts | cookie lh-locale par navigateur | fr / en | SSR, bascule, labels et ARIA |

Pas de nouvelle table de données ni système de toasts dans cette évolution. Les tableaux et leurs sélections existants restent gouvernés par leurs contrats de graphe/plugin.

## Navigation et actions

- Une nouvelle session reste un brouillon jusqu’à l’envoi natif ; configurer un fournisseur ne doit pas envoyer le brouillon.
- Ouvrir une conversation existante réutilise son identifiant et son historique.
- Sur mobile, la navigation se ferme après changement de route ; elle ne détruit pas la session en cours.
- Une fenêtre reçoit le focus, bloque l’arrière-plan, ferme uniquement la couche admissible avec Escape et rend le focus à un contrôle encore présent.
- Changer de langue n’est ni une navigation ni une réinitialisation : réponses en cours, texte, sélection, sessions et références des outils restent intacts.

## Données et effets

Le serveur reste propriétaire des conversations et des tours ; fermer le navigateur n’annule pas automatiquement un tour. Un refus ou une panne conserve les brouillons. Une tentative dont le résultat est incertain se réconcilie avec l’enregistrement canonique avant de renvoyer une mutation.

Les confirmations de suppression nomment la conséquence et gardent les cases destructives supplémentaires décochées par défaut. Les modifications mobile/i18n ne changent ni ces valeurs ni la portée de suppression.

## Langues et contenus

Français et anglais sont proposés ; français par défaut dans ce fork. Le choix suit l’appareil via le cookie non secret `lh-locale`, lu côté serveur pour la langue HTML initiale. Hors provider (fixtures/primitives), le rendu anglais existant reste le fallback.

Les traductions portent sur les contrôles, aides, états, ARIA et erreurs connus de l’application. Les contenus rédigés par l’apprenant, réponses du modèle, noms personnels, code et chemins restent inchangés. Un message inconnu reste lisible en anglais, sans le masquer. La langue d’interface n’est pas une réécriture rétroactive des cours.

## Connexion, hors ligne et sécurité

Les échecs réseau restent visibles et réessayables ; aucun mode hors ligne pédagogique n’est ajouté. L’installation à l’écran d’accueil est une amélioration navigateur. Les conversations et les réponses API ne sont pas placées dans un cache de service worker.

Le serveur source n’a pas de compte utilisateur : l’accès de production doit rester derrière la barrière authentifiée documentée dans DEPLOYMENT. Aucun repli automatique vers une clé API payante. Les nouvelles autorisations de fournisseur et l’usage automatique respectent les contrôles upstream et le choix explicite de l’utilisateur.

## Validation

Tester les états vides, chargement, erreur, reprise et succès ; le chemin principal clavier ; un écran étroit ; les deux langues ; les noms longs ; un changement de langue avec brouillon non vide. Un test simulé à 390 px ne prouve pas le comportement de Safari iOS, du clavier virtuel ou d’une installation réelle.
