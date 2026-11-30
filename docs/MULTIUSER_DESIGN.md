# Comptes privés et isolation des profils

Architecture validée pendant la mission : comptes créés manuellement par l’administrateur, **une origine, un processus, un profil et un réseau Docker par utilisateur**. Le code de la passerelle est implémenté ; la validation en production et les résultats de bascule sont consignés séparément dans les documents de déploiement. Aucun modèle IA ni abonnement du propriétaire n’est partagé automatiquement.

## Pourquoi une instance par utilisateur

LearnHarness upstream possède un profil global par processus : `config.ts` résout ses chemins à l’import, les stores et plugins sont des singletons, les clés sont reflétées dans l’environnement, et les tâches/abonnements ont des registres globaux. Ajouter un identifiant aux requêtes n’isolerait pas ces ressources. Les runtimes distincts conservent les formats et APIs upstream tout en séparant conversations, graphe, fichiers, cartes/échéances FSRS, progression, réglages, plugins, modèles et credentials.

```text
learning.mimtech.fr          → connexion et transfert d’identité
owner.learning.mimtech.fr    → session owner → runtime owner → profil existant
alice.learning.mimtech.fr    → session alice → runtime alice → profil alice
```

La séparation d’origine protège aussi les cookies, brouillons et stockages navigateur. Un ancien onglet d’un compte ne doit pas pouvoir lire les API d’un autre compte après une connexion dans le même navigateur. Chaque compte installe sa PWA depuis son propre sous-domaine.

L’identifiant, l’origine et le profil sont durablement rattachés à la même personne.
L’administrateur ne doit jamais les réattribuer à un nouvel apprenant, même après
une désactivation : il crée un nouvel identifiant et un profil neuf. Renommer le
nom de connexion d’une même personne ne change pas cette règle.

## Contrat d’authentification

`gateway/server.mjs` est un serveur Node autonome, derrière Nginx HTTPS, lié à `127.0.0.1:4110`. Il ne monte aucun profil pédagogique et ne reçoit ni credentials IA ni socket Docker.

- Registre privé `accounts/users.json` : version 1, tableau `users`, champs exacts `id`, `username`, `passwordHash`, `enabled`, `sessionVersion`, `upstreamPort`. Le fichier et ses écritures atomiques sont en mode 600, son dossier en 700. Les IDs sont des labels DNS minuscules ; noms et ports sont uniques.
- Mots de passe : scrypt, sel aléatoire et paramètres enregistrés ; saisie masquée ou stdin explicite, jamais argument de commande. Les erreurs de connexion restent génériques. Le coût de vérification est borné par IP, compte normalisé et deux dérivations simultanées sans file d’attente. Le proxy accepte au plus 64 requêtes actives par compte et 256 au total, flux SSE et téléversements compris ; le dépassement est refusé immédiatement avec un délai de nouvelle tentative, sans file d’attente. Les vérifications périodiques regroupent les flux qui partagent une session.
- Sessions à secret de 256 bits, dont seule l’empreinte est enregistrée dans `state/sessions.json`. La durée de 365 jours glisse avec l’usage authentifié, à un jour près. Le cookie `__Host-lh-session` est propre à l’hôte, avec `Secure`, `HttpOnly`, `SameSite=Lax` et `Path=/`. Le cookie d’un compte ne donne aucun accès sur l’hôte d’un autre, même copié manuellement. L’activité d’un enfant peut prolonger l’échéance serveur du parent. Le cookie du portail se renouvelle sur l’origine centrale, lors d’une visite avec ce cookie encore valide.
- Une suspension, un changement de mot de passe ou une modification manuelle de l’autorité du compte invalide ses sessions. Les connexions persistantes sont revérifiées. La connexion centrale conserve un cookie host-only `__Host-lh-portal` dont seule l’empreinte est stockée ; les sessions obtenues par transfert lui sont rattachées. Une nouvelle connexion centrale dans ce navigateur révoque cette ancienne famille et ses flux, en conservant les sessions des autres appareils. La déconnexion depuis une session rattachée révoque sa famille. Les connexions directes sur un sous-domaine sont indépendantes : leur déconnexion ferme uniquement cette session. Il n’est pas promis de déconnexion globale de tous les comptes et appareils.
- Connexion directe sur le sous-domaine : GET `/auth/login`, puis POST de formulaire avec cookie/jeton CSRF et Origin exact. Le compte authentifié doit correspondre au label de l’hôte. GET `/api/account` retourne seulement `id`, `username`, `expiresAt`.
- Connexion centrale : après vérification du mot de passe et du CSRF, une page authentifiée soumet un formulaire POST au sous-domaine attendu. Le ticket 256 bits figure uniquement dans son corps, expire après une minute, est stocké haché et supprimé durablement avant admission. Le destinataire impose l’origine centrale exacte et le compte cible. Il n’existe aucun callback GET transformant un code arbitraire en session. Le domaine central ne sert aucune donnée pédagogique. Le ticket porte côté serveur l’empreinte de sa famille portail ; l’enfant vérifie que ce parent reste valide et ne peut pas expirer après lui.
- Les écritures exigent l’origine exacte ; les lectures privées avec une autre Origin sont refusées. Les réponses privées sont sans cache, sans CORS partagé, avec COOP/CORP same-origin et une politique de référent qui ne divulgue aucun chemin ni paramètre. Les en-têtes de routage envoyés par le client sont remplacés. Les runtimes ne peuvent ni recevoir ni remplacer les cookies de session.

Les documents HTML de connexion, transfert et déconnexion utilisent
`Referrer-Policy: strict-origin`. Un formulaire natif soumis depuis un document
`no-referrer` peut envoyer `Origin: null`, même à sa propre origine ; accepter
cette valeur contournerait la protection attendue. La politique des documents
conserve donc l’origine nécessaire au contrôle CSRF et au transfert central vers
le sous-domaine, sans envoyer le chemin ou la chaîne de requête à un autre site.
Les autres réponses de la passerelle gardent son réglage `no-referrer`. Le
reverse proxy doit rester cohérent : un en-tête `no-referrer` ajouté après celui
d’un document réintroduirait le refus des formulaires dans le navigateur.

L’interface de connexion et de déconnexion est en français et anglais. Le garde client contrôle l’identité au retour arrière BFCache, au focus et lors des signaux de déconnexion entre onglets. Il masque l’ancien contenu pendant une vérification incertaine, garde les brouillons lors d’une panne réseau et impose une navigation complète si la session change. La passerelle reste la frontière d’autorisation.

Après une connexion directe ou un transfert central accepté, la réponse émet
`Clear-Site-Data: "cache"` uniquement. Le script protégé par nonce efface encore
les clés `lh.*` et `lh:*` de `localStorage` et `sessionStorage`, signale le
changement aux autres onglets puis impose une navigation complète. Il ne demande
pas l’effacement du service worker de confiance ni de sa souscription : une simple
réauthentification après expiration de session ne révoque pas le consentement
aux rappels. Elle ne déclenche aucune nouvelle demande de permission ni inscription
push automatique. La déconnexion explicite conserve
`Clear-Site-Data: "cache", "storage"`, avec le même nettoyage ciblé et la
révocation serveur ; les navigateurs qui appliquent cet en-tête effacent aussi
le stockage du site et ses enregistrements de service worker.

## Provisionnement et réseau

L’administrateur lance `gateway/provision.mjs` sur le serveur. Le CLI conserve le verrou hôte `.release-update.lock` pendant toute l’opération, afin de sérialiser le provisionnement avec l’activation d’une release. Le workflow conserve aussi le même verrou exclusif que les modifications du registre pendant vérification, création, contrôle de santé et admission. Un runtime qui échoue ne crée aucun compte actif. Un échec d’écriture après lancement arrête uniquement le nouveau runtime ; les profils ne sont jamais supprimés.

Le contrat administratif est `deploy/launch-user.sh <id> <port> <profile-path>` et `deploy/stop-user.sh <id>`. Le propriétaire conserve `/var/www/learnharness/profile` et le port 4109 ; les autres comptes utilisent `/var/www/learnharness/profiles/<id>` et les ports 4200–4299, publiés uniquement sur loopback. Chaque runtime a son bridge /29, son volume et son certificat HTTPS individuel. La politique réseau des scripts de déploiement doit être activée et revue avant ouverture : règles limitées aux réseaux LearnHarness, refus des réseaux privés, de l’hôte et des autres runtimes, sorties web publiques et DNS nécessaires aux fournisseurs personnels.

La passerelle ne provisionne jamais un conteneur depuis une requête web. Le runtime est non privilégié, sans montage du système hôte et sans socket Docker. L’usage vise des utilisateurs connus et des plugins de confiance : ce montage n’est pas une sandbox générale pour l’exécution de code hostile. Les outils de laboratoire nécessiteront un exécuteur dédié sans secrets.

Sur le serveur sans Node global, le déploiement prépare le binaire officiel `toolchain/node`. Depuis `/var/www/learnharness`, après démarrage et contrôles du propriétaire :

```sh
active_release=$(cat current-release.txt)
# Initialisation uniquement : ne pas recréer owner s’il existe déjà.
toolchain/node "releases/$active_release/gateway/cli.mjs" add --file /var/www/learnharness/accounts/users.json --id owner --username mmr --port 4109
# Pour un nouveau compte : fournir le mot de passe par stdin depuis une saisie privée.
toolchain/node "releases/$active_release/gateway/provision.mjs" alice alice 4200 --password-stdin
toolchain/node "releases/$active_release/gateway/cli.mjs" disable --file /var/www/learnharness/accounts/users.json --id alice
toolchain/node "releases/$active_release/gateway/cli.mjs" set-password --file /var/www/learnharness/accounts/users.json --id alice
```

Ne jamais coller un mot de passe dans l’historique du shell. Le registre doit être sauvegardé séparément des profils. Un verrou orphelin après interruption exige une vérification administrative avant retrait ; il n’est pas supprimé automatiquement pendant une autre opération.

## Migration et fournisseurs IA

Le profil personnel existant reste le volume du compte `owner` : pas de copie vers de nouveaux comptes, pas de transformation des conversations ou des échéances. La bascule prévoit sauvegarde privée, arrêt de l’ancien writer, contrôle de santé du runtime isolé, tests croisés synthétiques, puis remplacement de Basic Auth par la passerelle. Les fichiers temporaires, comptes synthétiques et secrets de tests doivent être retirés après contrôle.

Chaque nouveau profil démarre sans clé et sans modèle préconfiguré. L’utilisateur configure ses propres fournisseurs dans les réglages natifs, avec leurs limites et leur facturation. Les modèles locaux doivent être accessibles selon la politique réseau explicite du déploiement ; localhost dans un conteneur désigne ce conteneur. Aucune exception vers un réseau privé n’est accordée automatiquement.

Le callback OAuth distant est spécifique au runtime. Le helper administratif ChatGPT se connecte directement au sous-domaine attendu, vérifie `/api/account`, puis relaie uniquement le callback opaque de cette tentative au conteneur prévu. Il ne copie jamais la connexion Codex ou celle d’un autre utilisateur. La connexion réelle et l’inférence avec un fournisseur sont des vérifications volontaires distinctes des tests synthétiques.

La passerelle autorise uniquement le script statique de confiance
`/learning-sw.js`, copié dans sa propre image et servi sans cache persistant.
Les autres scripts et alias de chemin demandés comme service worker sont refusés,
et les réponses des runtimes ne peuvent pas fournir `Service-Worker-Allowed`.
Ce worker n’intercepte aucune requête et ne conserve ni cours, ni réponse API,
ni clé dans un cache hors ligne. Les rappels demandent une permission facultative
et un enrôlement propres à l’appareil ; leur consentement reste distinct de la
durée d’une session de connexion.

## Vérifications

Les suites `multiuser-accounts`, `multiuser-handoffs`, `multiuser-client`, `multiuser-ui` et `multiuser-gateway` utilisent des profils et serveurs synthétiques, sans fournisseur IA. La matrice couvre les empreintes et permissions, révocations, flux SSE, API de données/réglages/plugins/jobs/providers, hôtes et origines croisés, entêtes forgés, tickets de transfert à usage unique, protection CSRF, plafonds de dérivation et état navigateur. Au gel du code, les 69 tests multiutilisateurs, le typecheck global et le lint ciblé passent. La revue indépendante a également vérifié le transfert, les origines et la révocation des familles avec des sondes synthétiques. La revue réseau et les contrôles réels de bascule restent requis avant de présenter la production comme validée.
