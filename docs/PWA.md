# LearnHarness sur téléphone et notifications

L’interface web responsive français/anglais et le manifeste d’installation sont complétés par les fiches, séances courtes et rappels Web Push facultatifs de phase 2. **La phase 2 est déployée et ses contrôles indépendants passent ; la transaction de livraison est confirmée `COMMITTED`.** Le serveur indique que les rappels sont disponibles, sans appareil enregistré et avec calendrier désactivé. Aucune notification sur téléphone n’est revendiquée.

**Réserve mobile — retour utilisateur :** la PWA ajoutée à l’écran d’accueil d’un iPhone est jugée insuffisamment responsive et ergonomique. L’utilisateur n’a pas testé Safari en onglet ni Android ; la portée du problème et sa cause restent à déterminer. Les contrôles à 390/768/1 280 px restent valables pour les scénarios exécutés et ne constituent pas une validation complète de l’ergonomie mobile. La recherche d’outils de QA est en cours ; aucune correction UI ni nouvelle suite n’a été réalisée pour ce retour. Voir [MOBILE_VALIDATION.md](MOBILE_VALIDATION.md).

La suite globale de phase 2, avant le correctif Chrome décrit ci-dessous, compte 5 956 tests : 5 954 réussis, deux ignorés, aucun échec ni annulation. La livraison du correctif sans plan a été contrôlée sur le serveur : une vraie leçon vide retourne ses sources avec `200` et `nodes: []`. Les contrôles d’interaction navigateur décrits ci-dessous restent ceux de la fixture compilée, sans les confondre avec des essais sur téléphone physique.

Chaque compte possède sa propre origine et son profil serveur. Mac, iPhone, iPad et Android retrouvent les données du même compte, sans partager les cours, cartes, réglages ni connexions IA avec un autre utilisateur. Il s’agit d’une application web installable, pas d’une application native publiée sur l’App Store ou Google Play.

## Installation

1. Ouvrir [learning.mimtech.fr](https://learning.mimtech.fr) et se connecter à son compte.
2. Installer la page de l’origine personnelle après redirection, par exemple `owner.learning.mimtech.fr`, pour conserver ce compte comme destination.
3. Sur iPhone/iPad, utiliser Safari → Partager → Sur l’écran d’accueil.
4. Sur Android, utiliser Chrome → menu → Installer l’application ou Ajouter à l’écran d’accueil. La disponibilité et le libellé dépendent du navigateur.
5. Ouvrir l’icône LearnHarness. Si la fenêtre autonome demande une connexion, se reconnecter : le navigateur peut séparer ses contextes de session.

Les instructions sont disponibles dans Réglages → Général. L’installation reste facultative et le site fonctionne dans un onglet normal. Aucun bouton ne prétend déclencher une capacité que le navigateur ne fournit pas.

Les métadonnées publiques utilisent les chemins exacts suivants :

```text
/manifest.webmanifest
/icons/icon-192.png
/icons/icon-512.png
/icons/apple-touch-icon.png
```

Les icônes reprennent `build/icon-flat.svg`, avec la licence et les mentions d’origine. Ces exceptions n’ouvrent ni les pages privées, ni `/api/`, ni les données du profil.

## Connexion, service worker et confidentialité

Une connexion au serveur est nécessaire pour les conversations, les cartes et les séances de révision de cette version web. Réviser des cartes existantes ne fait pas d’appel de modèle IA ; cela ne constitue pas une promesse de fonctionnement hors ligne ou d’hébergement gratuit.

Le code phase 2 inclut **un seul service worker de confiance**, servi directement par la passerelle au chemin exact `/learning-sw.js`. Il ne provient pas d’un runtime ou d’un plugin. La passerelle continue de refuser les autres enregistrements de service worker et ne transmet pas une autorisation arbitraire de scope issue du backend.

Ce worker reçoit les messages push et affiche par défaut un texte générique français/anglais. Il n’intercepte pas les requêtes `fetch`, ne met en cache ni leçons, conversations, clés, réponses d’API ou payloads push, et n’exécute pas de synchronisation pédagogique silencieuse. La présence de ce script dans la distribution ne lui donne aucune souscription : l’utilisateur doit activer explicitement l’appareil.

L’origine du compte est une identité de sécurité durable ; elle ne doit jamais être réattribuée à une autre personne. Le login et le handoff de connexion utilisent `Clear-Site-Data: "cache"` afin de purger les réponses obsolètes sans supprimer automatiquement le worker et sa souscription. La **déconnexion explicite** purge cache et stockage (`"cache", "storage"`). Après déconnexion, vérifier l’état de l’appareil et le réactiver si le navigateur a supprimé son enregistrement. L’autorité côté serveur reste obligatoire même si un navigateur conserve un ancien worker.

La connexion dans Chrome en HTTPS de production est vérifiée : portail central → handoff → origine personnelle, puis présence de l’espace et du cours, sans publier leurs identifiants ou titres. Le correctif poussé `4edda33e` remplace la politique HTML `no-referrer` qui amenait Chrome à envoyer `Origin: null` par `strict-origin`, dans la passerelle et les deux configurations Nginx. La passerelle alignée est active (image `17a050580426`, révision `4edda33e`) ; les réponses publiques du portail et de l’origine personnelle présentent `strict-origin` aux deux niveaux Nginx/passerelle. Le backend, l’image applicative et le marqueur de livraison phase 2 restent inchangés. Cette correction conserve les contrôles d’origine, elle n’autorise pas les requêtes d’origine nulle.

Une nouvelle fixture Chrome authentifiée valide séparément le contrat de purge : après login direct, `Clear-Site-Data: "cache"` conserve un worker enregistré (un enregistrement, permission `default`) ; après logout, `"cache", "storage"` laisse zéro worker et l’API retourne `401`. L’ancienne limite du harnais `403` est donc levée pour ce scénario synthétique. Le handoff intersite de la fixture `.localhost` reste volontairement refusé ; le handoff réel est validé en HTTPS de production. Ces essais ne créent ni souscription ni notification réelle. Les 45 tests ciblés de la passerelle et les 33 tests multiutilisateur/Study Push reproduits par le responsable passent, avec typecheck/lint sans erreur et un avertissement préexistant.

## Fiches après validation d’étape

La politique validée est : l’IA propose la fin d’étape, l’humain confirme, puis la fiche est générée automatiquement. L’option `automaticGeneration=true` est appliquée et relue pour `owner` ; elle reste désactivée par défaut pour les autres comptes. Le modèle Économique du compte et son consentement natif d’arrière-plan restent nécessaires ; ce réglage ne les connecte ni ne les autorise à la place de l’utilisateur. Les rappels sur téléphone gardent leurs deux accords distincts décrits ci-dessous.

## Révisions courtes

La page `/review` propose des séances de **3, 5 ou 10 minutes de temps actif**, fondées sur les cartes et échéances Flashcards/FSRS existantes. Un bail d’activité serveur de 15 secondes borne le temps imputé quand l’onglet disparaît. La disparition de la page, la pause ou l’expiration du budget ne note jamais une carte à la place de l’apprenant.

Une notation envoyée dont l’acquittement est incertain reste en attente de réconciliation. Le retour dans l’application ne doit ni la renvoyer sous une nouvelle identité, ni passer à une autre carte en présumant un succès. Une révision terminée ne constitue pas une mesure de maîtrise universelle ; les réponses et les preuves d’activité restent distinctes d’une compétence acquise.

## Activer les rappels : deux accords séparés

Cette section décrit le **service de phase 2 déployé**, dont les contrôles HTTP indépendants passent. Le statut serveur indique zéro appareil et un calendrier désactivé ; les essais sur appareils réels restent à faire. Aucun calendrier ni appareil de production n’a été activé par les tests documentés.

1. Dans les réglages de rappels, choisir volontairement les jours, l’heure, le fuseau, les heures calmes et un éventuel report, puis enregistrer le calendrier. Les rappels sont désactivés par défaut ; aucune heure implicite n’autorise un envoi.
2. Utiliser ensuite **Activer les rappels sur cet appareil**. Cette action déclenche la demande de permission du navigateur et l’enregistrement de la souscription pour ce compte et cet appareil.

Accepter le calendrier n’autorise pas tous les appareils. Accepter la permission du navigateur ne remplace pas le calendrier enregistré. Un refus ou une révocation laisse les leçons et la liste de révisions utilisables. Les réglages peuvent désactiver les rappels ou retirer un appareil sans supprimer les cartes ni modifier FSRS. Il n’y a pas de demande automatique à l’ouverture du site.

Dans la refonte locale, un exercice déjà préparé par le coach, une carte à réviser ou une nouvelle carte disponible suffit à déclencher le rappel. Les trois cas partagent la limite d’un rappel programmé par appareil et par jour. Une première séance peut être proposée avant toute notation, dans la limite quotidienne du paquet. Le rappel ne déclenche aucun appel IA.

À l’ouverture des réglages, LearnHarness peut proposer un horaire à partir des 50 dernières séances de révision avec au moins une carte notée, dans les 30 derniers jours. Il faut une demi-heure de départ plus fréquente que les autres sur trois jours distincts au minimum, dans le fuseau et les jours choisis, hors des heures calmes. Sélectionner la suggestion modifie seulement le brouillon. Il faut enregistrer pour changer le calendrier.

### Conditions sur les appareils

| Plateforme | Conditions | Vérification réelle restant nécessaire |
| --- | --- | --- |
| iPhone/iPad | iOS/iPadOS 16.4 ou ultérieur, application ajoutée à l’écran d’accueil puis ouverte depuis son icône, permission après un geste direct. | Installation, accord/refus, application fermée et appareil verrouillé, réglages Concentration. |
| Android | Navigateur compatible Push API, Notifications API et Service Workers, HTTPS, permissions du site et du système. Installation et permission push sont distinctes. | Navigateur du téléphone cible, restrictions batterie, application fermée et réseau interrompu. |

Les capacités sont détectées dans le navigateur. Sur iOS, les modes Concentration et les réglages système restent prioritaires ; aucun abonnement Apple Developer Program n’est requis pour le Web Push standard. [WebKit : Web Push sur iOS/iPadOS](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/).

Le worker affiche une notification persistante ; l’application ne s’appuie pas sur `new Notification()` comme solution mobile. Un service worker actif permet de recevoir les messages quand l’onglet est fermé, sans nécessiter un cache hors ligne. [MDN : notifications](https://developer.mozilla.org/en-US/docs/Web/API/Notifications_API/Using_the_Notifications_API), [MDN : Push API](https://developer.mozilla.org/en-US/docs/Web/API/Push_API).

### Autorité, planification et transport

La passerelle publie une autorité de compte valable **au maximum 30 secondes**, montée en lecture seule dans le runtime concerné. Avant chaque tentative réseau, le service exige une autorité fraîche correspondant au compte et à la souscription. Un compte suspendu, une autorité périmée, absente ou modifiée ne donne pas le droit d’envoyer. Le mécanisme est décrit dans [RUNTIME_AUTHORITY.md](RUNTIME_AUTHORITY.md).

Le calendrier et les tâches sont persistants côté serveur ; le service tourne dans le runtime supervisé, sans dépendre de l’onglet ou d’un timer de téléphone. Il ne s’agit pas d’un ordonnanceur `ctx.workers`, et un serveur arrêté n’envoie rien. Les calculs utilisent le fuseau enregistré, notamment `Europe/Paris`, avec contrôles d’heures calmes, jours, report et déduplication par compte/appareil/date locale.

Les `PushSubscription` (endpoints et clés de chiffrement) et les clés VAPID privées restent dans des fichiers privés du profil, à côté de `LH_AUTH_FILE`, hors Git, logs et contexte des modèles. Le code impose une liste d’opérateurs push HTTPS et bloque les destinations privées, redirections et réponses non bornées pour éviter de transformer une souscription en accès réseau arbitraire. [MDN : PushSubscription](https://developer.mozilla.org/en-US/docs/Web/API/PushSubscription), [MDN : subscribe et VAPID](https://developer.mozilla.org/en-US/docs/Web/API/PushManager/subscribe).

L’envoi est limité à la fenêtre prévue, avec une durée de vie de transport **d’au plus deux heures**. Les réponses temporaires explicites peuvent être retentées de façon bornée ; une erreur réseau laissant l’acceptation incertaine n’est pas suivie d’un renvoi aveugle. Un redémarrage ne transforme pas une tentative `sending` non résolue en permission de doublon. Les abonnements expirés sont retirés et les tâches encore en attente réévaluées.

Le service revérifie la disponibilité des cartes avant l’envoi et annule un rappel devenu inutile. Un message déjà confié au transport peut néanmoins arriver après une révision faite sur un autre appareil : ne pas promettre son effacement. Une réponse HTTP 201 prouve l’acceptation par le service push, **pas sa livraison, son affichage ou une révision effectuée**. [RFC 8030 : fiabilité et expiration](https://datatracker.ietf.org/doc/html/rfc8030#section-7.4).

Dans la refonte locale, **Afficher la notion sur l’écran verrouillé** permet d’inclure le nom de la notion (64 caractères maximum) d’un exercice prêt ou, à défaut, d’une carte disponible. Ce choix concerne tous les appareils inscrits du profil. Les autres comptes et les anciens réglages restent discrets par défaut. Aucune réponse ou erreur n’est transmise. Les notifications de test restent génériques.

Le clic ouvre `/coach` pour une séance préparée ou `/review` pour les cartes et les tests. Le worker n’accepte aucune URL du message. Si la session a expiré, le login puis le handoff retrouvent cette destination interne après contrôle d’identité. L’état dû est rechargé, sans écraser le brouillon d’une autre leçon déjà ouverte.

Web Push n’est pas une alarme à la seconde. Le système, le réseau ou les permissions peuvent retarder ou empêcher l’affichage. Safari exige une notification visible ; le worker ne doit pas recevoir de push silencieux pour lancer FSRS ou un modèle. [Apple : envoi Web Push](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers).

## Vérifications et limites

La phase 1 a validé le manifeste, les dimensions PNG, les réponses locales et la configuration des ressources publiques. La phase 2 dispose de tests ciblés pour le service push et le transport (37 tests et trois sondes), la passerelle/les leases (29 tests et trois sondes), le correctif de purge login/handoff/déconnexion (44 tests), le worker (cinq tests), l’interface de rappels (27 tests, dans un groupe historique de 71) et les révisions (14 tests UI, avec d’autres suites de service). Ces groupes peuvent se recouper et ne représentent pas le total global du projet. La suite globale après le correctif du chat sans plan, avant le correctif Chrome, compte 5 956 tests Node, dont 5 954 réussis et deux ignorés, sans échec ni annulation ; le TypeScript global et le lint passent, avec un avertissement préexistant. La revue indépendante compte 127 tests et deux sondes, sans P1/P2 dans son périmètre. Les contrôles indépendants de la version déployée passent, y compris les quatre API Study et le redémarrage ciblé du runtime et de la passerelle avec persistance des données. Le paquet standalone précédemment contrôlé passe après correction du traçage : 63 traces NFT de production sans chemin privé ni extérieur, garde standalone passant. Le smoke compilé complet passe deux fois avec cartes/FSRS de fixtures, rejeu idempotent, isolation de deux profils et clé VAPID publique seule, sans tentative réseau externe. Le contrôle navigateur sur fixture compilée passe pour édition/sauvegarde/versions, historique, archivage/restauration, cartes associées, révision de trois minutes (pause/reprise, révélation, note et fin), recherche, paramètres et FR → EN → FR sans modifier les données. Aucune erreur JavaScript ni aucun débordement à 390/768/1 280 px n’ont été observés ; les cibles contrôlées mesurent au moins 44 px. Les scénarios Chrome de connexion/purge sont confirmés séparément ci-dessus ; aucun push réel n’est validé ; la transaction de livraison est confirmée `COMMITTED`. Le bilan intégré est suivi dans [STUDY_VALIDATION.md](STUDY_VALIDATION.md).

Les contrôles utilisent des profils et transports synthétiques ; ils n’activent aucune permission sur le téléphone de l’utilisateur. L’installation physique, l’affichage de vraies notifications iOS/Android, le clavier virtuel, la rotation, les modes Concentration/batterie, le hors-réseau et le retour après expiration de connexion nécessitent des essais sur ses appareils. Les tests synthétiques ne prouvent aucune qualité pédagogique. La connexion ChatGPT a depuis été confirmée séparément (disponible, connecté, usage du plan activé, sans erreur), avec relais temporaire fermé. Aucun appel IA n’a été lancé par le responsable ; le modèle choisi et la qualité d’une vraie réponse restent à vérifier.

L’installation repose sur HTTPS et un manifeste valide dans les navigateurs compatibles ; un service worker n’est pas nécessaire à la seule installation. Le worker de ce fork existe pour les rappels facultatifs, avec les restrictions ci-dessus. [Next.js : PWA](https://nextjs.org/docs/app/guides/progressive-web-apps), [MDN : rendre une PWA installable](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Making_PWAs_installable).
