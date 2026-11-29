# QA mobile locale

L’outillage utilise Node 26.13.1 conformément à .nvmrc. Il reproduit les parcours LearnHarness dans un profil synthétique, puis vérifie les corrections sur la même application compilée.

| Outil | Version installée | Emplacement |
| --- | --- | --- |
| Playwright Test | 1.65.1 | dépendance de développement verrouillée |
| axe-core / @axe-core/playwright | 4.14.1 / 4.14.1 | dépendances de développement verrouillées |
| Appium | 4.0.2 | installation globale Node 26 via nvm |
| XCUITest | 13.8.4 | ~/.appium |
| UiAutomator2 | 10.4.1 | ~/.appium |
| Chromium / WebKit Playwright | 1255 / 2388 | ~/Library/Caches/ms-playwright |

Appium doctor XCUITest ne signale aucune correction requise. applesimutils est une option non installée, utile à la gestion de permissions Simulator ; les scénarios ne l’utilisent pas. Xcode, les outils CLI Apple, les SDK et ffmpeg sont détectés.

Appium doctor UiAutomator2 passe également ses 7 vérifications, sans correction requise. bundletool.jar (App Bundles) et GStreamer (streaming) restent optionnels. L’environnement Android utilisé est ANDROID_HOME=/Users/mr/Library/Android/sdk et JAVA_HOME=/Applications/Android Studio.app/Contents/jbr/Contents/Home, sans changement de profil shell.

## Préparation reproductible

Depuis la racine du dépôt :

    source ~/.nvm/nvm.sh
    nvm use
    npm ci
    npm run plugins:setup
    node node_modules/playwright/cli.js install --no-shell chromium webkit

Le projet utilise le Chromium complet avec channel chromium ; il ne télécharge pas un second Chromium headless-shell. Le cache standard est partagé avec les autres projets, sans copie dans le dépôt. Si le cache npm utilisateur est inaccessible au bac à sable agent, employer le cache distinct documenté dans LOCAL_SETUP.md. La forme suivante se propage aussi aux npm ci enfants de plugins:setup, sans changer le propriétaire du cache utilisateur :

    NPM_CONFIG_CACHE=/tmp/learnharness-npm-cache npm ci
    NPM_CONFIG_CACHE=/tmp/learnharness-npm-cache npm run plugins:setup

Pour réinstaller les composants Appium avec les versions vérifiées dans le registre npm :

    npm install --global appium@4.0.2
    appium driver install --source=npm appium-xcuitest-driver@13.8.4
    appium driver install --source=npm appium-uiautomator2-driver@10.4.1
    appium --version
    appium driver list --installed
    appium driver doctor xcuitest
    ANDROID_HOME="$HOME/Library/Android/sdk" JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home" appium driver doctor uiautomator2

Les installations de drivers dans le même APPIUM_HOME restent séquentielles. Aucun profil shell n’est modifié. Le lancement de navigateurs, de Simulator ou d’Appium depuis le bac à sable Codex peut nécessiter l’escalade d’exécution macOS ; un échec EPERM/SIGABRT avant ouverture de la page relève alors de l’outillage.

## Compiler une fois, tester le paquet

Les tests utilisent la distribution standalone réellement livrable. Après un changement UI ou de bundle de plugin, le responsable d’intégration construit une seule fois :

    npm run build
    node scripts/build-server.mjs

Ne pas lancer plusieurs builds Next concurrents. Une fixture lancée conserve son instantané compilé : elle n’a pas de HMR et ne prouve pas qu’un changement source est présent. Après un build, arrêter puis relancer la fixture. LH_MOBILE_QA_STANDALONE permet de désigner un autre paquet local contenant server.js.

    npm run test:mobile
    npm run test:mobile -- tests/mobile-e2e/chat.spec.ts --project=iphone-webkit
    npm run test:mobile -- tests/mobile-e2e/accessibility.spec.ts --project=android-chromium

playwright.config.ts définit iPhone 13 WebKit, iPhone SE WebKit et Pixel 7 Chromium. Les scénarios peuvent aussi réduire le viewport à 320 px, passer en paysage ou simuler un visualViewport raccourci. Ces mesures sont des régressions géométriques ; elles ne constituent pas une preuve de clavier UIKit/Gboard réel.

Dans chat.spec.ts, le projet Chromium prépare la lecture avec un vrai mouse.wheel. Playwright refuse cette entrée dans son WebKit mobile et son API touchscreen fournit ici tap, sans geste de balayage. Le scénario WebKit déclare donc explicitement son setup géométrique dans les annotations et les pièces jointes : WheelEvent synthétique pour le suivi applicatif, puis placement du scroll par le DOM. Ce setup ne prouve aucun swipe iPhone. Les clics, les hit-tests de cibles de 44 px et la stabilité du scroll à moins de 2 px restent vérifiés dans le navigateur.

La preuve de geste iOS provient séparément d’Appium et identifie la surface vérifiée : Safari en onglet ou PWA installée. Les gestes de lecture PWA V3 enregistrés contrôlent le défilement natif, le repli du dock, l’ouverture/fermeture de Stats et de la conversation complémentaire, la conservation de l’ancre et des brouillons, puis le retour en bas. Ils constituent une vérification native distincte du placement géométrique WebKit. Ces traces sans envoi ne valident pas le composer après une soumission.

Le runner importe les tests avec tsx sous Node 26. Le helper tests/mobile-e2e/i18n.ts lit le catalogue public par fs et évite d’importer le chargeur JSON de Next dans Playwright.

## Fixture commune et données

Chaque test crée son propre profil temporaire neuf. La copie du paquet est partagée par les tests d’une invocation, mais leurs chats, réglages, cartes, sessions, auth.json et autorité de compte sont distincts. Le runner ne lit pas le profil personnel ni ses connexions.

La fixture contient :

- 50 sessions créées avec les contrats natifs, dont une longue leçon avec question explain ouverte et 16 entrées d’usage explicitement synthétiques, ainsi qu’une session Practice avec un problème natif actif et son ACK propre ;
- des paragraphes, du code long, des mathématiques affichées, un tableau, TikZ, CircuitikZ et PGFPlots ;
- une fiche issue d’un checkpoint natif, ses cartes importées et une révision courte ;
- trois plugins activés et trois paquets Flashcards avec propositions et indices ;
- trois rôles de modèles reliés au connecteur personnalisé natif, vers un serveur OpenAI-compatible déterministe sur loopback ;
- une autorité de compte temporaire pour les réglages de rappels, calendrier désactivé et aucun appareil inscrit.

Le faux serveur de modèles ne relaie rien et ne journalise pas les prompts ou images. Ses réponses servent uniquement aux interactions ; elles n’évaluent pas la qualité pédagogique d’un modèle. Les appels HTTP de réglages restent réels, dont la validation du catalogue. Aucun endpoint de test n’est ajouté à l’application.

Le processus de l’application bloque les connexions sortantes hors loopback. Playwright bloque aussi les origines externes. Une tentative externe fait échouer le nettoyage du test. Les exceptions JavaScript non interceptées sont jointes dans uncaught-page-errors et font échouer le parcours.

Les specs importent test et expect depuis ./fixtures. Elles reçoivent qa.origin, qa.manifest et qa.request(path, options). Le manifeste expose les chemins source/composer/practice/library/sheet/review, les identifiants de modèles et paquets, practiceChatId/problemCallId pour le problème actif et navigation pour la session du fond de liste initial. qa.request maintient les mutations sur la seule origine locale et ajoute les en-têtes Origin/CSRF attendus.

## Safari et PWA dans Simulator

Pour une origine locale stable utilisée par Safari et l’icône installée :

    LH_MOBILE_QA_PORT=53600 npm run mobile:qa:serve

Le runner affiche l’origine, le manifeste privé et le dossier des preuves. Sans port explicite, il réserve un port disponible. Arrêter avec Ctrl-C avant de réutiliser le port ; le processus enfant et le faux serveur de modèles sont arrêtés, puis la copie volumineuse du paquet est supprimée.

Appium reste sur loopback avec le seul driver requis et un port dédié :

    appium --address 127.0.0.1 --port 53512 --use-drivers xcuitest
    appium --address 127.0.0.1 --port 53522 --use-drivers uiautomator2

Utiliser un Simulator/AVD dédié. Le scénario iOS vérifie séparément Safari en onglet et la PWA ajoutée à l’écran d’accueil : mode standalone, safe areas, clavier logiciel réel, défilement et réouverture. WebKit Playwright complète cette vérification ; il ne remplace pas Safari iOS.

Android Emulator peut joindre le même serveur sans exposition réseau du Mac :

    adb -s IDENTIFIANT_QA reverse tcp:53600 tcp:53600

Le navigateur du périphérique utilise http://127.0.0.1:53600. Les versions de plateforme et observations sont consignées séparément dans IOS_PWA_QA.md et ANDROID_MOBILE_QA.md.

Un iPhone physique exige sa présence et les étapes utilisateur de confiance, Developer Mode et, selon le transport, de signature WebDriverAgent. Les validations Simulator, Playwright et téléphone physique restent identifiées séparément. L’autorisation et la réception des notifications push sur un vrai iPhone constituent un contrôle distinct des parcours de mise en page.

## Accessibilité et preuves

accessibility.spec.ts utilise axe-core sur les pages natives et les états ouverts : navigation, question, Drawing Pad, Practice vide puis avec un brouillon de six lignes sans soumission, historique de fiche et révision Flashcards. Ses six cas couvrent chacun 12 états de la fixture, sans constituer un audit de tout le graphe de l’application. Les règles WCAG A/AA 2.0, 2.1 et 2.2 et les bonnes pratiques sont contrôlées. Les violations sont classées par gravité et surface ; les vérifications incomplètes sont jointes séparément pour revue humaine. Les violations confirmées serious/critical font échouer le contrôle. Les mesures de cibles tactiles, d’occlusion et de focus restent dans les scénarios d’interaction.

Le runner affiche un dossier temporaire privé avec rapport HTML, captures, traces en cas d’échec, journaux et manifeste. Aucune preuve brute n’est ajoutée à Git. La copie du standalone est supprimée après chaque invocation ; les traces utiles et petits profils synthétiques sont conservés pour diagnostic. Les répertoires usuels playwright-report, test-results et blob-report sont aussi ignorés.

Les navigateurs sont téléchargés une fois dans le cache utilisateur ; aucun conteneur ni runtime iOS supplémentaire n’est téléchargé par ce runner. Les dépendances QA restent dans devDependencies. npm audit --omit=dev effectué après installation rapporte zéro vulnérabilité de production.
