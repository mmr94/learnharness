# Vérification Android mobile

Cette vérification utilise exclusivement des profils synthétiques locaux. Les captures, XML Appium et journaux restent dans le répertoire temporaire privé de QA ; aucun compte Google, compte de production ou fournisseur IA personnel n’est utilisé.

## Environnements distincts

| Environnement | Configuration | Ce qu’il peut prouver |
| --- | --- | --- |
| Playwright `android-chromium` | Chromium 159, profil tactile Pixel 7, 412 × 839 px ; paysage 863 × 360 px dans le scénario de rotation | Mise en page, conservation du brouillon, accès aux actions, gestes délivrés par le moteur de navigateur |
| Android Emulator | Android 16 / API 36 arm64, image Google APIs Play Store déjà installée ; écran 1080 × 2400 px, densité 420 | Comportement Android et Chrome dans un système Android émulé, clavier logiciel et installation sur écran d’accueil lorsqu’ils sont effectivement exercés |
| Appium | Appium 4.0.2, UiAutomator2 10.4.1 ; serveur limité à `127.0.0.1:4725` | Pilotage de l’interface Android native, inspection du clavier et captures du système |
| Téléphone physique | Aucun appareil Android disponible pendant l’inventaire | Aucune conclusion sur un téléphone Android physique |

Le Chrome fourni dans l’image Android est **133.0.6943.137**. Ce navigateur est une version antérieure au Chromium de Playwright ; aucune mise à jour via un compte Google n’a été effectuée. Le profil Pixel de Playwright ne reproduit ni Gboard ni le conteneur d’une PWA installée.

Le diagnostic `appium driver doctor uiautomator2` réussit avec zéro correctif requis. Les deux outils optionnels absents sont `bundletool.jar` (App Bundles) et GStreamer (streaming). Le SDK est `/Users/mr/Library/Android/sdk` et le JDK utilisé est celui d’Android Studio, `/Applications/Android Studio.app/Contents/jbr/Contents/Home` ; aucun profil shell n’est modifié.

## Isolation de l’émulateur

L’AVD `LearnHarnessQAAndroid36` utilisé pendant la campagne reposait sur l’image API 36 existante, sans téléchargement supplémentaire. Son répertoire, `ANDROID_AVD_HOME` et ses captures ont été placés sous `/private/tmp/learnharness-mobile-qa-android`. Il était configuré avec deux cœurs, 2 Gio de RAM, une partition de données de 2 Gio et un cache de 128 Mio, avec les instantanés désactivés. L’occupation réelle mesurée atteignait environ 2,50 Gio, métadonnées et overlay QCOW2 compris. Après la campagne, le disque de cet AVD QA a été retiré. Les AVD d’autres projets, le SDK, les outils, l’image système préexistante et les preuves privées ont été conservés.

Le serveur LearnHarness de fixture écoute uniquement sur le Mac. Un `adb reverse` limité à l’AVD QA permet au navigateur Android de visiter `http://localhost:<port>/` sans exposer le serveur sur le réseau. L’URL `localhost` permet de tester un contexte de confiance local pour la PWA. Le serveur applicatif et son fournisseur synthétique restent isolés des comptes personnels.

## Régressions reproductibles

La suite commune exerce les mêmes parcours sur le projet Android Chromium : navigation, leçon technique longue, dessin, Flashcards, réglages, fiches et révision. Le scénario `android.spec.ts` complète ces contrôles par une rotation portrait → paysage → portrait avec une réponse de six lignes. Il vérifie le texte conservé, le focus, l’absence d’envoi implicite, l’absence de débordement de page et l’action d’envoi tactile atteignable. Il ne simule pas la présence d’un clavier Android.

Après la préparation du paquet compilé décrite dans [MOBILE_QA_SETUP.md](MOBILE_QA_SETUP.md) :

```sh
npm run test:mobile -- --project=android-chromium
```

Le runner crée un profil isolé pour chaque scénario et conserve les preuves sous le répertoire temporaire indiqué dans sa sortie. Les screenshots doivent être relus visuellement ; une réponse Appium ou une mesure géométrique seule ne valide pas le rendu.

Le scénario de rotation a réussi en français et en anglais sur le paquet de référence antérieur aux corrections UI (2/2, 8,2 s). Les captures portrait/paysage ont été relues. Ce résultat ne remplace pas la relance de la suite sur le paquet final. Un premier essai a identifié une question synthétique invalide (`quiz` sans choix) ; le seed partagé a été corrigé pour employer la question libre native `explain` avec réponse engagée, puis le scénario a été relancé avec succès.

`android.spec.ts` couvre également le champ et l’envoi dans une fenêtre paysage de 863 × 122 px, sans envoi implicite. Les résultats du paquet de référence relèvent de la [matrice commune](MOBILE_VALIDATION.md).

## État des contrôles natifs

Le démarrage Android, la création de session UiAutomator2 et l’ouverture de Chrome ont été vérifiés. Le premier lancement de Chrome affiche « Use without an account » et indique que poursuivre vaut acceptation des conditions. Dans « Manage », l’option « Help improve Chrome’s features and performance » est activée au départ. Après l’accord explicite de l’utilisateur limité au profil QA, cette option a été décochée, son état `checked=false` capturé et relu, puis l’initialisation sans compte a été poursuivie. Les notifications facultatives de Chrome ont été refusées ; aucune permission de notification n’est accordée par ce test.

Les preuves fraîches du premier lancement sont `chrome-current.png`, `chrome-current.xml` et `chrome-current-activity.txt` ; l’état de télémétrie désactivée est dans `chrome-telemetry-disabled.*`, sous le répertoire privé des artefacts.

Un tap Appium sur le champ d’accueil affiche le véritable Gboard du système émulé. La capture stabilisée `android-baseline-home-keyboard-stable.png` le montre sous le compositeur. Appium indique `isKeyboardShown=true`, Android indique `mInputShown=true` et `mIsInputViewShown=true`, et la lecture CDP de Chrome mesure un passage de 412 × 783 à 412 × 471 px. Cette mesure ne remplace aucune propriété de `visualViewport`. Ce contrôle de référence porte uniquement sur l’ouverture du clavier ; les parcours du paquet intégré figurent ci-dessous.

## Parcours natifs sur le paquet intégré

Les actions ci-dessous sont délivrées par Appium/Android dans Chrome et dans la PWA réellement ajoutée à l’accueil. CDP sert à lire les rectangles, le texte et les pixels du canvas ; aucun `PointerEvent`, style ou viewport n’est injecté pour constituer ces preuves.

| Parcours | Résultat observé | Preuve privée principale |
| --- | --- | --- |
| Chrome, réponse longue et Gboard | Saisie par événements clavier Android, texte conservé, envoi actif de 44 px atteignable, aucun débordement | `android-native-long-answer-keyboard.png` |
| Installation Android puis lancement par l’icône | Activité `WebappActivity`, `display-mode: standalone=true`, viewport 412 × 839 px | `android-pwa-launched.png`, `android-pwa-launch-geometry.json` |
| Accueil de la PWA avec Gboard | Viewport réel 412 × 527 px ; brouillon conservé et démarrage actif de 44 × 44 px atteignable | `android-pwa-home-keyboard-native.png`, JSON de géométrie associé |
| Navigation et réglages | Recherche dans 50 sessions, ouverture de leçon, défilement tactile des raccourcis, réglages et fermeture fonctionnels | `android-pwa-navigation-keyboard.png`, `android-pwa-settings-keyboard.png`, `android-pwa-lesson-from-search.png` |
| Drawing Pad | Drag tactile : 0 → 947 pixels d’encre ; Annuler : retour à 0 | `android-pwa-native-drawing-geometry.json` |
| Référence Drawing Pad avec Main | Pans natifs : début et fin lisibles ; aucune encre créée, Annuler reste désactivé | `android-pwa-reference-start.png`, `android-pwa-reference-end.png` |
| Révision courte | Choix 3 minutes → démarrage → révélation → pause → reprise → fin ; aucune carte notée | `android-pwa-review-revealed.png`, `android-pwa-review-paused.png`, `android-pwa-review-ended.png` |
| Rotation Android en paysage | Brouillon conservé à 863 × 360 px ; le clavier se ferme pendant la rotation | `android-pwa-landscape-geometry.json` |
| Paysage puis Gboard, avant correction | **Régression identifiée :** viewport réel 863 × 122 px ; champ recouvert par l’en-tête, envoi recouvert par Stats. Deux swipes natifs ne les récupèrent pas | `android-pwa-landscape-keyboard-open.png`, `android-pwa-landscape-after-scroll.png`, `android-pwa-landscape-short-probe.json` |
| V3, premier focus vide en portrait | Champ actif, vide et visible, avec Gboard réellement ouvert et viewport 412 × 527 px | `android-v3-empty-focus.png`, `android-v3-focus-initial.json` |
| V3, Teach en paysage avec Gboard | Dans 863 × 122 px, champ visible puis envoi de 44 px récupéré par 4 petits swipes natifs ; brouillon conservé, aucun POST | `android-v3-teach-short-field.png`, `android-v3-teach-short-send.png`, `android-v3-teach-short-verified.json` |
| V3, Practice en paysage avec Gboard | Problème natif avec raisonnement libre ; champ, envoi de 44 px et Stats de 44 px accessibles successivement par scroll ; brouillon conservé, aucun POST | `android-v3-practice-short-field.png`, `android-v3-practice-short-send.png`, `android-v3-practice-short-stats.png`, JSON `-verified` associés |

La régression très courte a été corrigée par le propriétaire du chat puis revérifiée dans V2 et V3. Lorsque le budget de contenu du dock atteint zéro, son bloc complet, Stats compris, défile dans les 62 px disponibles sous l’en-tête. Les contrôles sont accessibles successivement ; le test ne prétend pas les afficher simultanément dans 122 px.

Pour reproduire les gestes après rotation, les sondes utilisent les bornes XML courantes de `android:id/content`. Dans cette session, `mobile: viewportRect` conservait un décalage de portrait de 136 px alors que le contenu paysage commençait à 74 px. Les gestes sont lents pour éviter qu’une impulsion courte n’envoie directement le bloc en fin de course. Ces adaptations du pilote de test ne changent aucun code du produit.

La première vue Drawing Pad conserve le contrat existant : référence fixe de 670 px, centrée et ancrée en bas, sans ajustement automatique à l’écran. Elle demande donc de déplacer la référence avec Main pour lire un texte large ; les pans natifs confirment que ses deux extrémités restent accessibles. Ce comportement demeure une limite de lisibilité initiale, distincte d’une perte du contenu exporté.

Flashcards conserve sa largeur de 40 rem en attendant le choix de l’utilisateur sur la proposition de 51 rem. Une limite de lisibilité reste observée : les titres très longs des paquets peuvent se replier dans environ 69 px. Une proposition CSS privée à 51 rem a été mesurée dans Chrome Android puis retirée : le nom passe à environ 245 px, le document reste à 412 px et les actions latérales demandent de défiler. Les fichiers `prototype-only-flashcards-51rem.*` sont explicitement des prototypes, sans patch source ni déploiement, et ne constituent pas une validation du produit livré.

Les premiers essais de remplissage par `UiAutomator setText` ne déclenchaient pas l’état React du champ éditable. Ils sont exclus des conclusions sur la saisie utilisateur ; les résultats retenus reposent sur des taps Gboard et des événements clavier Android. La PWA n’exposait pas son contenu dans l’XML natif de cette session UiAutomator2 : les taps sur cette surface utilisent les positions effectivement lues dans le rendu, avec captures système et contrôles CDP. TalkBack reste à tester.

Aucun quiz partagé n’a été soumis, aucune carte n’a été notée, aucun modèle personnel n’a été appelé et aucune permission de notification n’a été accordée. Ces résultats ne prouvent ni une livraison Web Push Android, ni le comportement sur téléphone physique, ni une version Chrome récente.

La capture antérieure nommée `chrome-first-launch-consent.png` montre l’écran d’accueil Android et est exclue des preuves de consentement. Son nom ne constitue pas une preuve de son contenu.

## Références des outils

- [Options de démarrage officielles de l’émulateur Android](https://developer.android.com/studio/run/emulator-commandline).
- [Gestionnaire AVD officiel](https://developer.android.com/tools/avdmanager) : l’installation locale dispose encore de cet outil historique ; aucun remplacement téléchargé pour cet audit.
- [Pilote officiel Appium UiAutomator2](https://github.com/appium/appium-uiautomator2-driver).
