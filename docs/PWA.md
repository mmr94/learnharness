# LearnHarness sur l’écran d’accueil

Cette version web partage le même serveur et les mêmes données sur Mac, iPhone,
iPad et Android. Le manifeste permet aux navigateurs compatibles de proposer une
installation sur l’écran d’accueil, dans une fenêtre autonome. Ce n’est pas une
application native distribuée sur l’App Store ou Google Play.

## Installation

1. Ouvrir [learning.mimtech.fr](https://learning.mimtech.fr) et s’authentifier.
2. Sur iPhone/iPad, utiliser Safari → Partager → Sur l’écran d’accueil.
3. Sur Android, utiliser Chrome → menu → Installer l’application ou Ajouter à
   l’écran d’accueil. Le libellé et la disponibilité dépendent du navigateur.
4. Ouvrir l’icône LearnHarness. Si la fenêtre autonome redemande l’authentification,
   se connecter à nouveau : le navigateur peut séparer ses contextes de connexion.

Les instructions sont aussi disponibles dans Réglages → Général. Aucun bouton
personnalisé ne prétend déclencher l’installation sur un navigateur qui ne fournit
pas cette capacité. Le site reste utilisable dans un onglet normal.

## Connexion et confidentialité

Une connexion au serveur est nécessaire pour les cours, les conversations et les
appels IA. Aucun service worker, cache hors ligne des conversations, synchronisation
automatique en arrière-plan ou permission de notification n’a été ajouté.
L’installation sur l’écran d’accueil ne donne aucun accès supplémentaire aux données
et ne remplace pas l’authentification du serveur.

Le manifeste contient uniquement le nom public, les couleurs et les chemins des
icônes. Pour les navigateurs qui le chargent sans authentification, le reverse proxy
peut rendre publics ces chemins exacts :

```text
/manifest.webmanifest
/icons/icon-192.png
/icons/icon-512.png
/icons/apple-touch-icon.png
```

Conserver la protection sur la page d’accueil, les routes `/api/` et les données.
Ne pas rendre public un dossier entier ou une route de connexion pour résoudre un
problème d’installation. Les icônes reprennent `build/icon-flat.svg`, sous la licence
et les mentions d’origine du projet.

## Vérifications et limites

Le 29 novembre 2026, les deux tests de `tests/pwa-manifest.test.ts` passent : champs
d’installation, absence de données de profil dans le manifeste et dimensions
réelles des PNG. Le serveur local répond en HTTP 200 pour `/manifest.webmanifest`
avec `application/manifest+json`, puis pour les trois icônes avec `image/png` et les
dimensions déclarées. La page contient le lien du manifeste, l’icône Apple, les
métadonnées Apple et le viewport adapté au téléphone. Ces vérifications locales ne
valident pas encore la configuration HTTPS/authentification du déploiement distant.

Une émulation de largeur mobile ne prouve pas l’installation sur un appareil réel.
La proposition d’installation, la persistance de connexion dans la fenêtre autonome,
le clavier iOS/Android et l’authentification derrière le reverse proxy restent à
vérifier sur les appareils de l’utilisateur.

Sources consultées le 29 novembre 2026 :

- [Next.js : Progressive Web Applications](https://nextjs.org/docs/app/guides/progressive-web-apps).
- [MDN : rendre une PWA installable](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Making_PWAs_installable).

Ces références confirment qu’un service worker n’est pas requis pour l’installation
dans les navigateurs qui prennent en charge cette forme d’application ; HTTPS et
un manifeste valide sont nécessaires. Les choix de présentation et d’installation
restent propres au navigateur.

## Notifications de révision : évolution préparée, non activée

Les rappels mobiles font partie de la prochaine évolution demandée. La version
actuelle ne demande aucune permission de notification, n’enregistre aucune
souscription push et n’envoie aucun rappel. Le plan pédagogique et le modèle de
révision sont décrits dans la [roadmap de personnalisation](ROADMAP_PERSONNALISATION.md).

### Conditions sur les appareils

| Plateforme | Conditions à prévoir | Vérification nécessaire |
| --- | --- | --- |
| iPhone/iPad | iOS/iPadOS 16.4 ou ultérieur ; application ajoutée à l’écran d’accueil puis ouverte depuis son icône ; permission demandée après une action explicite. | Installer l’application réelle, autoriser/refuser les notifications, la fermer puis tester appareil verrouillé. |
| Android | Navigateur prenant en charge Push API, Notifications API et Service Workers ; HTTPS ; autorisations du site et du système. L’installation et la permission de notification sont deux opérations distinctes. | Chrome sur le téléphone cible, permissions du navigateur/système, restrictions de batterie, application fermée et réseau interrompu. |

Sur iOS, les notifications s’intègrent notamment aux modes Concentration. Les
capacités doivent être détectées dans le navigateur ; le nom du navigateur seul
ne prouve pas leur disponibilité. L’abonnement Apple Developer Program n’est pas
nécessaire pour ce Web Push standard. [WebKit : Web Push sur iOS et iPadOS](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/).

La demande « Activer les rappels sur cet appareil » devra suivre un geste de
l’utilisateur, sans demande automatique à l’ouverture du site. En cas de refus,
conserver la liste des révisions dans l’application et expliquer comment modifier
le réglage du navigateur. Sur mobile, utiliser les notifications persistantes du
service worker, pas le constructeur `new Notification()` réservé à d’autres
contextes. [MDN : utilisation des notifications](https://developer.mozilla.org/en-US/docs/Web/API/Notifications_API/Using_the_Notifications_API).

Un service worker **actif** est nécessaire pour recevoir les messages push, même
si l’onglet n’est pas ouvert. Il ne nécessite pas de cache hors ligne des leçons.
La future implémentation devra conserver cette séparation : réception/affichage
des rappels d’un côté, conversations, clés et données pédagogiques privées de
l’autre. [MDN : Push API](https://developer.mozilla.org/en-US/docs/Web/API/Push_API).

### Livraison et exécution en arrière-plan

Web Push ne constitue ni une alarme à heure exacte ni un processus permanent sur
le téléphone. Une réponse HTTP 201 du service push signifie que le message a été
accepté, sans prouver sa livraison. Les messages peuvent expirer, y compris avant
la durée de vie proposée ; les souscriptions peuvent aussi expirer. La révision
due devra donc rester visible dans l’application, même si aucun rappel n’arrive.
[RFC 8030 : acceptation, expiration et fiabilité](https://datatracker.ietf.org/doc/html/rfc8030#section-7.4).

Le réseau, les autorisations révoquées, les réglages de notification et les
politiques du système peuvent retarder ou empêcher un affichage. Il faudra tester
ces limites sur les appareils réels, sans annoncer une livraison garantie. Safari
exige une notification visible à la réception : un push silencieux utilisé pour
réveiller un calcul ou synchroniser des données peut entraîner la révocation de
permission. [Apple : envoi de notifications Web Push](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers).

### Contrat technique proposé pour la suite

Ces points sont des choix d’architecture proposés pour la future version, pas des
capacités présentes ni des obligations du standard :

1. **Réutiliser les échéances FSRS existantes.** Le serveur calcule les rappels à
   partir de la source pédagogique de référence ; il ne maintient pas un second
   calendrier concurrent. Un rappel n’appelle pas de modèle IA.
2. **Planifier sur le serveur.** Ajouter une file durable et un ordonnanceur
   relançable après redémarrage, indépendant de l’onglet, des timers du service
   worker et des agents temporaires `ctx.workers`. Enregistrer les instants en
   UTC, la zone choisie (initialement `Europe/Paris`) et les heures calmes en heure
   locale ; tester les changements d’heure et les changements de zone.
3. **Respecter l’accord par appareil.** Séparer consentement aux rappels, réglages
   horaires et souscriptions. Prévoir une action de désabonnement qui met aussi à
   jour le serveur, ainsi que le retrait des souscriptions invalides. Les données
   `PushSubscription` contiennent l’endpoint et les clés de chiffrement ; elles
   restent privées et hors Git et des logs. La clé VAPID privée reste au serveur.
   [MDN : PushSubscription](https://developer.mozilla.org/en-US/docs/Web/API/PushSubscription),
   [MDN : subscribe et clé publique VAPID](https://developer.mozilla.org/en-US/docs/Web/API/PushManager/subscribe).
4. **Limiter les rappels.** Définir une clé de déduplication par profil, appareil
   et créneau de révision ; revalider les échéances juste avant l’envoi ; annuler
   les rappels encore en attente quand l’apprenant révise. Un message déjà confié
   au service push peut encore arriver : utiliser une durée de vie adaptée,
   regrouper les doublons et revalider l’état à l’ouverture plutôt que promettre
   de rappeler ou d’effacer tout message déjà transmis.
5. **Préserver la confidentialité.** Proposer par défaut un texte générique comme
   « Votre séance de révision est prête », sans titre de cours, erreur personnelle
   ou extrait de leçon sur l’écran verrouillé. Le lien ouvre un chemin de la même
   origine, repasse par l’authentification puis recharge les révisions actuelles ;
   il ne contient ni secret ni autorisation réutilisable.
6. **Tester le transport sans fragiliser l’accès privé.** Souscriptions et réglages
   doivent être authentifiés et protégés contre les requêtes intersites. Pour un
   futur script de service worker public, autoriser uniquement son chemin statique
   exact si le navigateur en a besoin ; ne jamais ouvrir `/api/` ou les données.
   Vérifier les mises à jour du service worker et le retour de connexion après un
   clic sur notification derrière le proxy d’authentification.

La validation future devra couvrir au minimum : accord et refus, désabonnement,
multiappareil, révision déjà faite, rappels dupliqués, redémarrage du serveur,
passage heure d’été/hiver, téléphone hors ligne, souscription expirée et clic sur
une notification avec une session de connexion expirée. Les résultats devront
distinguer « envoi accepté », « notification affichée » et « révision effectuée ».
