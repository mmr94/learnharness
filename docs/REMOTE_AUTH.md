# Connecter ChatGPT à un compte distant

LearnHarness utilise son propre flux **Continuer avec ChatGPT**. Le helper
administrateur ne copie aucun token de Codex, de Claude Code ou d’une autre
application. Il ne lance aucune inférence et ne configure aucune clé API.

## Comptes et origines séparés

Chaque compte du site possède son runtime, son stockage et son origine web :
par exemple `https://owner.learning.mimtech.fr` pour le compte initial `mmr`.
La connexion centrale sur `learning.mimtech.fr` peut distribuer l’utilisateur
vers son origine privée ; le helper utilise directement cette dernière.

La connexion au site et la connexion ChatGPT sont distinctes. Le helper se
connecte à la passerelle avec le formulaire et le cookie CSRF habituels, puis
conserve son propre cookie de session en mémoire uniquement. Il interroge
`/api/account` pour identifier le runtime correspondant au compte authentifié.
Les requêtes suivantes restent sur cette même origine HTTPS.

## Pourquoi un relais est nécessaire

Le code natif ouvre le callback OAuth sur un port libre de `127.0.0.1` **dans
le conteneur de l’utilisateur**. Un navigateur sur le Mac ne peut pas atteindre
ce loopback distant. Un simple tunnel vers le loopback du serveur hôte ne
suffit pas non plus avec les runtimes isolés en réseau bridge.

Le helper ouvre donc un serveur TCP temporaire sur le **loopback du Mac**, au
même port que le callback natif. Chaque connexion passe par une commande SSH
administrateur `docker exec -i`, puis par le petit programme
`scripts/oauth-relay.mjs` dans le conteneur sélectionné. Ce programme relie
stdin/stdout au callback `127.0.0.1` de ce conteneur. Il n’ouvre aucun port
supplémentaire sur le bridge et ne fournit aucune API Docker à la passerelle.

Le callback HTTP garde son `Host` et ses octets d’origine. Le contrôle du
`state`, du nonce, du PKCE, de l’identité et de l’autorisation de forfait reste
exclusivement celui du flux LearnHarness existant. Le serveur effectue
l’échange de code et le stockage des credentials dans le profil concerné.
Le helper ne lit ni ne transfère ces credentials.

Le callback loopback exact et les autorisations sont décrits dans la
[documentation OpenAI sur l’inscription et la connexion](https://developers.openai.com/siwc/token-sharing-open-source/sign-in).
Le [guide OpenAI des VM auto-hébergées](https://developers.openai.com/siwc/token-sharing-open-source/self-hosted-vms)
décrit une procédure de transfert protégé des credentials. Ce fork utilise
un relais réseau pour conserver le flux natif sans import de credentials.
Cette adaptation n’est pas présentée comme une procédure de relais officiellement
certifiée par OpenAI.

## Prérequis administrateur

- Déploiement HTTPS et passerelle de comptes opérationnels. Le runtime privé
  doit déjà exister et être associé au compte par l’administrateur.
- Runtime nommé `learnharness-user-<id>`, avec le programme
  `/app/scripts/oauth-relay.mjs` et Node.js disponibles dans l’image.
- Accès SSH **administrateur** par clé depuis le Mac vers
  `mmr@163.172.111.35`, port `31292`, avec empreinte déjà vérifiée dans
  `known_hosts`. Cet administrateur doit pouvoir exécuter `docker exec`.
- Node.js sur le Mac, à la version indiquée dans `.nvmrc`.
- Fichier local privé `.env.deployment-access`, JSON UTF-8 contenant
  `url`, `username`, `password`. L’URL doit être **l’origine privée du compte**,
  par exemple `https://owner.learning.mimtech.fr`, sans chemin ni paramètres.
  Ce fichier contient le mot de passe du site, **pas** de token ChatGPT.
  Il doit appartenir à l’utilisateur, être en mode `0600` et ne pas être un
  lien symbolique. Le préfixe `.env.` est exclu de Git et protégé par le garde
  de chemins sensibles du tuteur.

## Intervention personnelle

Depuis le dossier du projet sur le Mac :

```sh
nvm use
node scripts/remote-chatgpt-login.mjs
```

1. Garder le terminal ouvert. Le helper établit sa session de site, vérifie le
   compte et démarre la tentative OAuth native dans son runtime. Il ne demande
   aucun mot de passe SSH et conserve la vérification stricte d’empreinte.
2. Ouvrir dans le navigateur le fichier HTML privé dont le chemin est affiché,
   puis cliquer **Continuer avec ChatGPT**. Ce fichier est temporaire et ne doit
   pas être partagé : l’URL d’une reconnexion peut inclure un indice d’identité.
3. Effectuer personnellement la connexion OpenAI. Choisir le compte/espace de
   travail voulu et examiner l’autorisation d’utiliser le forfait. Une connexion
   d’identité seule ne suffit pas.
4. Attendre le message du terminal. Le helper exige un compte actif connecté
   avec `planEnabled: true`. Il supprime le lien et le relais local puis tente
   de révoquer **sa propre** session de passerelle ; il ne déconnecte pas le
   navigateur habituel. Une session de helper non révoquée après une interruption
   réseau reste privée et expire selon la politique de la passerelle.
5. Dans LearnHarness, choisir explicitement les modèles **Puissant**,
   **Économique** et **Vision** dans le catalogue de ce compte. Examiner
   séparément l’autorisation d’utilisation en arrière-plan.

Le helper ne confirme ni le quota disponible ni la qualité du tuteur. Les limites
restent celles du fournisseur, sans repli vers une clé API. Le mot de passe du
site n’est transmis qu’au formulaire HTTPS de l’origine privée prévue ; il
n’apparaît pas dans la ligne de commande, les sorties, le fichier HTML ni les
requêtes de modèle.

Pour utiliser un autre fichier privé, sans mot de passe dans la commande :

```sh
node scripts/remote-chatgpt-login.mjs --access-file /chemin/prive/access.json
```

## Autres utilisateurs : limite actuelle

**Ne pas partager le compte SSH administrateur.** Ce helper est un outil
d’administration, pas une fonction publique de la passerelle. Il peut assister
la première connexion d’un utilisateur dans son runtime ; l’utilisateur doit
saisir personnellement son authentification OpenAI et consentir lui-même.
Le compte du site, le runtime et le fournisseur ciblés doivent être vérifiés
avant cette assistance.

La passerelle ne possède pas de commande publique `docker exec`, de pool de
tokens ou de partage de modèles configurés entre utilisateurs. Sans assistance
administrateur pour ce relais, une connexion nécessitant le callback loopback
distant reste une étape manuelle ; une API explicitement choisie par
l’utilisateur ou une installation locale sont d’autres modes possibles, avec
leurs conditions et coûts propres. Aucun de ces modes n’est activé en secours.

## Annulation, limites et erreurs

Une seule tentative de connexion doit être menée à la fois par runtime. Une
tentative déjà en cours est refusée sans l’annuler. La tentative native expire
après trois minutes ; le helper s’arrête légèrement avant. `Ctrl+C`, un refus
HTTP ou la fin du délai ferment les ressources locales et les processus SSH
créés par le helper.

Chaque callback est limité à **64 KiB par direction**, **35 secondes** et
**quatre connexions simultanées**. Ni les octets HTTP, ni les codes OAuth, ni les
cookies, ni les diagnostics bruts SSH ne sont journalisés par les relais.

Le helper n’envoie pas automatiquement l’opération native distante `cancel` :
elle n’a pas d’identifiant de tentative et pourrait annuler une nouvelle
connexion démarrée ailleurs. Si nécessaire, annuler depuis
**Réglages → Fournisseurs**, puis relancer. La tentative native expire aussi
seule.

| Situation | Action |
| --- | --- |
| Port local occupé | Annuler dans Fournisseurs puis relancer pour obtenir un nouveau port. Ne pas tuer un autre service. |
| SSH indisponible | Vérifier clé, port `31292`, empreinte et autorisation Docker de l’administrateur ; ne pas désactiver `StrictHostKeyChecking`. |
| HTTP 401/403 | Vérifier le compte du site, l’origine privée dans le fichier d’accès, HTTPS et les contrôles d’origine du proxy. |
| Aucun cookie de session | Utiliser l’origine directe du compte ; le helper ne traite pas le transfert inter-origines de la connexion centrale. |
| Callback inaccessible | Vérifier le nom du runtime, le programme de relais dans son image et garder le helper ouvert. |
| Connexion sans forfait autorisé | Revoir compte, espace de travail, consentement et éligibilité OpenAI ; ne pas ajouter de clé API pour masquer l’erreur. |

## Validation

Les tests `tests/remote-chatgpt-login.test.ts` vérifient le formulaire CSRF et les
cookies de la passerelle, l’origine exacte, la redirection OAuth, les arguments
SSH, les permissions du fichier privé, l’annulation, les refus et les délais.
Un callback HTTP synthétique traverse le vrai programme de relais stdio pour
vérifier le `Host` et la réponse, sans OpenAI ni Docker réels.

Une authentification personnelle réelle et une éligibilité fournisseur valides
restent nécessaires ; leur résultat doit être consigné séparément du bilan des
tests. Aucun test synthétique ne prouve cette éligibilité.
