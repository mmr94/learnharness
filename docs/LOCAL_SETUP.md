# Installation locale — LearnHarness personnel

État préparé le 29 novembre 2026 sur Mac Apple Silicon. Base : LearnHarness `0.7.0`, commit upstream `2112f61f` (l’historique et la licence AGPL-3.0-only sont conservés).

## Dépôt et environnement

- Fork : https://github.com/mmr94/learnharness
- Copie locale : `/Users/mr/dev/learn`.
- `origin` : fork personnel ; `upstream` : `https://github.com/amosblomqvist/learnharness.git`.
- Branche de travail : `dev/personal-learning-setup`.
- Node : `26.13.1` arm64 via nvm, déclaré dans `.nvmrc` ; npm `11.20.0`. La CI upstream utilise Node 26. Node 22 était disponible initialement mais n’est pas la version retenue pour cette installation.
- Codex CLI installé : `0.153.4`. Il n’est pas un fournisseur CLI natif de cette version de LearnHarness.
- Claude Code installé lors de l’audit : `2.1.234` ; le contrat LearnHarness exige au moins `2.1.259`. Il reste désactivé dans l’application jusqu’à une mise à jour et une vérification du mode de facturation.

## Installation reproductible

Dans un terminal ordinaire :

```sh
cd /Users/mr/dev/learn
source ~/.nvm/nvm.sh
nvm install
nvm use
npm ci
npm run plugins:setup
npm run dev
```

Les trois commandes d’installation/lancement sont bien celles du code actuel. `plugins:setup` génère les SDK locaux ignorés puis installe les dépendances verrouillées des projets d’extensions. `dev` prépare les quatre paquets core et le guide d’écriture de plugins avant de démarrer Next sur **http://localhost:3000**.

Aucune clé n’est nécessaire pour ouvrir l’interface. Le serveur écoute sur localhost ; ne pas ajouter `-H 0.0.0.0` pour résoudre un problème d’accès mobile public.

L’aperçu demandé pendant cette installation utilise **http://localhost:58991**, démarré avec `npm run dev -- --port 58991`. Le port par défaut reste 3000 pour un prochain lancement. Ne pas démarrer un second serveur sur le même profil pendant que cet aperçu tourne.

Sur ce poste, le bac à sable d’exécution de l’agent ne pouvait pas écrire dans le cache npm utilisateur. La solution employée, sans changement de propriétaire ni sudo, est un cache distinct :

```sh
npm_config_cache=/tmp/learnharness-npm-cache npm ci
npm_config_cache=/tmp/learnharness-npm-cache npm run plugins:setup
```

Electron 44 distribue son binaire à la demande. Pour le préparer explicitement avec un cache inscriptible :

```sh
electron_config_cache=/tmp/learnharness-electron-cache node node_modules/electron/install.js
```

Attention à la casse exacte de `electron_config_cache`. Le premier essai avec une autre variable laissait Electron utiliser `~/Library/Caches/electron`. Le binaire est ensuite installé dans `node_modules/electron/dist/`.

Le lancement Next dans le bac à sable agent a nécessité l’autorisation d’accès aux notifications de fichiers macOS (FSEvents). Ce n’est pas une modification du code ni une opération sudo à reproduire dans un terminal normal.

## Profils et variables d’environnement

Le fichier privé `.env.local`, ignoré par Git, configure ce poste :

```dotenv
NEXT_TELEMETRY_DISABLED=1
LH_DATA_DIR=/Users/mr/dev/learn/data/personal
```

Le profil personnel est isolé du `data/` de référence que certains tests upstream utilisent. `.env.example` fournit un exemple non secret pour les autres installations. Ne pas copier `.env.local` dans une image Docker.

| Élément | Emplacement local |
| --- | --- |
| Conversations, parcours, usage et images | `data/personal/chats/*.json` |
| Tâches persistantes | `data/personal/jobs/*.json` |
| Propositions, raisonnements, sources et couverture | `data/personal/graph/` |
| Réglages et instructions personnalisées | `data/personal/settings.json`, `prompts/` |
| Données des extensions core | `data/personal/core-plugin-data/<id>/` |
| Extensions communautaires | `data/personal/plugins/<id>/{dist,data}/` |
| Clés et liaison serveur personnalisé | `auth.json` à la racine, sauf `LH_AUTH_FILE` explicite |
| Connexions par abonnement | `chatgpt-credentials.json`, `github-copilot-credentials.json`, `xai-credentials.json`, à côté de `LH_AUTH_FILE` |

Les fichiers d’authentification sont du JSON privé à permissions restrictives, **pas un coffre chiffré**. Ne jamais afficher leur contenu dans des logs ou les inclure dans Git. Un seul serveur doit écrire dans un même profil. La version desktop distribuée utilise son propre profil sous `~/Library/Application Support/LearnHarness/`, distinct de ce profil de développement.

Les clés issues de l’environnement peuvent prendre priorité sur celles enregistrées. Lors de l’installation, aucune variable de clé des fournisseurs examinés n’était présente ; aucune clé API payante n’a été ajoutée. Ne jamais imprimer leurs valeurs pour diagnostiquer un problème.

## Connexions IA et facturation

### ChatGPT — priorité

Le code actuel prend en charge **Sign in with ChatGPT dans le serveur web/dev et dans Electron**. Il utilise un client OAuth propre à LearnHarness, le consentement du compte et les limites du plan. Il ne reprend pas l’authentification de Codex et n’a pas de repli automatique vers une clé API.

1. Ouvrir **Réglages → Fournisseurs → Continuer avec ChatGPT** sur le Mac qui héberge le serveur local.
2. Terminer personnellement l’authentification chez OpenAI et vérifier l’autorisation d’utilisation du plan dans le consentement.
3. Choisir explicitement les modèles **Puissant**, **Économique** et **Vision** dans les modèles accessibles au compte.
4. Vérifier le consentement d’utilisation en arrière-plan pour l’extraction/recherche/génération de cartes. Il est indépendant d’une simple connexion au compte.
5. Envoyer une demande simple au tuteur, par exemple « Explique en français ce que mesure une tension électrique et pose-moi une question courte. »

L’éligibilité du compte, le quota et la qualité d’une réponse réelle ne sont pas établis par les tests à fournisseurs simulés. En cas de refus, conserver le message et réparer la connexion ; ne pas sélectionner automatiquement un fournisseur API.

Sources officielles : [SIWC pour applications open source](https://developers.openai.com/siwc/token-sharing-open-source), [enregistrement et connexion](https://developers.openai.com/siwc/token-sharing-open-source/sign-in), [conditions d’utilisation de SIWC](https://openai.com/policies/sign-in-with-chatgpt-terms/). L’utilisation du plan par une application locale ou un runtime que l’utilisateur contrôle reste soumise aux permissions et à l’éligibilité publiées.

Pour le serveur Mimtech, le callback loopback s’exécute sur **le serveur**, pas sur le téléphone. Utiliser la procédure de tunnel dédiée dans [REMOTE_AUTH.md](REMOTE_AUTH.md) ; aucune copie de tokens depuis une autre application.

### Claude Code — solution secondaire

L’intégration invoque le binaire officiel non modifié installé **sur la machine du serveur**, via un pont MCP local. Le CLI installé sur le Mac n’est pas disponible dans le conteneur Linux distant. La version Mac relevée est trop ancienne pour le contrat actuel.

Après mise à jour officielle, vérifier la version, la connexion native et `/status`, puis activer **Fournisseurs → CLI externe → Claude Code**. Ne pas extraire de tokens de `~/.claude` ou modifier les mécanismes d’authentification. Une clé `ANTHROPIC_API_KEY` présente dans l’environnement peut entraîner une facturation API même avec un abonnement : cette connexion n’est pas une garantie « abonnement uniquement ».

Références : [guide du dépôt](claude-code.md), [authentification et variables API](https://support.claude.com/en/articles/12304248-manage-api-key-environment-variables-in-claude-code), [conditions officielles Claude Code](https://code.claude.com/docs/en/legal-and-compliance).

### Ollama et serveur compatible OpenAI — facultatif

Aucun backend Ollama n’était installé/détecté pendant cette mission. Le fournisseur natif **Serveur personnalisé** accepte une URL complète telle que `http://localhost:11434/v1`, sans ajout automatique de `/v1`, avec authentification sans clé ou clé explicitement liée à cette URL. Il ne télécharge pas de modèles.

Sur Mimtech, `localhost` désigne le conteneur du compte, où Ollama n’est pas installé. Le loopback interne reste disponible pour les callbacks natifs. Les sorties vers l’hôte, le LAN et les autres runtimes sont bloquées ; seules les sorties DNS et HTTPS public sur 443 sont autorisées. Un Ollama sur le Mac ou l’hôte demande donc une exception réseau explicite administrée, actuellement absente. La recherche web « Ollama » utilise un service hébergé distinct du serveur local d’inférence. Les coûts inconnus ne doivent jamais être présentés comme gratuits. Voir [custom-providers.md](custom-providers.md).

## Web, Mac et téléphone

- `npm run dev` : application web sur le Mac.
- `npm run desktop:dev` : même interface avec enveloppe Electron ; le serveur de développement utilise les connexions web. Attendre l’arrêt du serveur précédent pour éviter deux propriétaires du profil ou un conflit de port.
- `npm run build`, puis `npm start` : version web compilée.
- `npm run desktop:dist` : distribution macOS signée/notariée de l’auteur, avec prérequis spécifiques ; ce n’est pas une commande de packaging personnel sans configuration.

L’interface mobile est la même application web. Le serveur distant est la source commune des cours et réglages des appareils connectés au même compte ; les profils Mac de développement et serveur restent distincts. Aucun profil personnel local n’est copié automatiquement sur le serveur.

Le français est le choix initial du fork ; **Général → Langue de l’interface** permet de revenir à l’anglais. Le cookie `lh-locale` est propre à chaque navigateur. Les leçons, réponses, titres personnels et code ne sont pas réécrits pendant la bascule. Voir [PWA.md](PWA.md) pour l’ajout à l’écran d’accueil et ses limites réelles.

## Extensions demandées

Flashcards, Drawing Pad et Rich Code Blocks sont activés dans le profil préparé. Le rendu des schémas techniques (TikZ/CircuitikZ/PGFPlots) est activé dans Rich Code Blocks. Coding Questions reste disponible dans les extensions intégrées, désactivé jusqu’à un choix explicite.

L’activation des extensions ne lance pas de génération IA. Flashcards demande un modèle lors de la génération, puis révise les cartes enregistrées avec FSRS-6 sans nouvel appel modèle. Drawing Pad fournit les images de raisonnement ; Rich Code Blocks rend des schémas statiques. Les modules sont du code de confiance avec les droits du processus, pas des extensions isolées.

## Premier parcours et validation pédagogique

La session native **« Électronique et informatique embarquée — du circuit électrique au firmware »** a été préparée sans inventer de diagnostic ou de leçon. Le programme et le texte d’ouverture prêt à envoyer sont dans [PARCOURS_EMBARQUE.md](PARCOURS_EMBARQUE.md).

Après connexion IA, ouvrir cette session, envoyer le texte d’ouverture et répondre au diagnostic. Le tuteur doit construire le parcours à partir de ce niveau réel. Pour chaque étape : expliquer son raisonnement, répondre aux vérifications, pratiquer puis reprendre la session après fermeture.

L’analyse source et les régressions couvrent les mécanismes suivants : prober → plan → teacher, questions progressives, correction pédagogique par instructions, pratique séparée, stockage des échanges et extraction en graphe. **Le graphe stocke des propositions et raisonnements, pas un score de maîtrise.** Une connaissance enseignée n’est pas une preuve de rétention ou d’exécution réussie.

## Qualité et résultats

Les commandes upstream sont conservées :

```sh
npm test
npm run typecheck
npm run lint
npm run build
python3 -B -m unittest discover -s tests/skills -v
```

Ne pas lancer le build pendant les tests ou des scripts qui modifient le profil de données. Le premier build parallèle aux tests a rencontré un fichier de données temporaire disparu pendant la copie standalone ; cela a déclenché une investigation de la trace instrumentation.

Les premiers contrôles avant les évolutions mobile/i18n : typecheck et lint réussis ; 53 tests Python réussis ; suite Node initiale de 5580 tests (5575 réussis, 2 ignorés, 1 échec de permission et 2 annulations liées au binaire Electron). Le test de lecture a ensuite réussi avec les permissions nécessaires (10/10) et les deux tests du helper Electron ont réussi après installation du binaire.

**Bilan d’intégration local :** 5 688 tests Node, dont 5 686 réussis et 2 ignorés, aucun échec ni annulation. Typecheck global et lint réussis (un avertissement upstream dans une fixture utilisant `<head>`). Le build Next, le chargement hors réseau des fournisseurs natifs (595 modules, aucune tentative réseau) et le démarrage de la distribution standalone hors du dépôt ont réussi. La distribution et les traces de production ont été contrôlées sans données privées embarquées. Le contrôle des comptes couvre 69 tests dédiés et six sondes indépendantes, dont révocation des sessions, accès croisés et libération des connexions interrompues. Les rapports ciblés sont dans [MOBILE_VALIDATION.md](MOBILE_VALIDATION.md), [I18N_COVERAGE.md](I18N_COVERAGE.md), [PWA.md](PWA.md) et [SECURITY_LOCAL_AUDIT.md](SECURITY_LOCAL_AUDIT.md). Les observations du serveur réel figurent dans [DEPLOYMENT.md](DEPLOYMENT.md).

Aucun appel à un modèle payant n’est requis par les suites automatiques. Les doubles/fournisseurs simulés ne valident ni l’abonnement réel ni la qualité pédagogique d’un tuteur.

## Synchroniser le fork

Conserver `main` proche de l’upstream et les adaptations sur la branche personnelle. Avant d’intégrer une mise à jour, vérifier l’arbre de travail et sauvegarder le profil complet (données **et** fichiers d’authentification séparés) dans un emplacement privé.

```sh
git status
git fetch upstream
git log --oneline HEAD..upstream/main
git diff HEAD...upstream/main -- package.json package-lock.json src/core/plugins.ts
# Depuis une branche propre de travail :
git merge upstream/main
npm ci
npm run plugins:setup
npm run typecheck
npm test
npm run lint
npm run build
```

Résoudre les conflits sans écraser les changements personnels ; inspecter les contrats des plugins et les formats de données. Tester sur une copie privée isolée avant d’ouvrir un profil existant avec une nouvelle version. Une sauvegarde de code n’est pas une sauvegarde de progression.

Pour les mises à jour de production : nouvelle version/image, vérifications, sauvegarde du profil, remplacement contrôlé d’un seul service et procédure de retour documentée dans [DEPLOYMENT.md](DEPLOYMENT.md). Ne jamais force-push pour se synchroniser.

## Sécurité et périmètre

Le mode web upstream n’a pas de login. Les protections Host/same-origin réduisent rebinding et requêtes croisées, sans identifier les utilisateurs. Ne pas publier son port brut. Sur Mimtech, la passerelle du fork identifie les comptes avec des sessions sécurisées et HTTPS. Le portail `learning.mimtech.fr` distribue les connexions ; chaque compte utilise sa propre origine, par exemple `owner.learning.mimtech.fr`, et un conteneur, profil, réseau et fournisseurs IA distincts. Les comptes sont administrés par CLI dans un `users.json` privé contenant des hachages scrypt, sans inscription publique. Voir [MULTIUSER_DESIGN.md](MULTIUSER_DESIGN.md) et [DEPLOYMENT.md](DEPLOYMENT.md).

Le code actuel possède une restriction facultative des dossiers sources sous **Agent → Outils → Accès aux fichiers** (`src/core/file-access.ts`, `src/server/file-access.ts`), en complément des chemins sensibles refusés. Certaines descriptions upstream ne reflètent pas encore cette préférence. Cette limite de lecture ne s’étend pas automatiquement aux processus arbitraires d’un plugin.

Ne jamais activer de capture brute de fournisseurs pour un simple diagnostic. Les répertoires générés, les clés, les conversations et `.env.local` restent exclus de Git. La distribution standalone doit passer les refus de fuite de données de `scripts/build-server.mjs`.
