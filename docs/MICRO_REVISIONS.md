# Micro-révisions et séance du jour

Guide de la version locale. Le cours peut continuer pendant que le serveur prépare des révisions. La fin d’une étape du cours reste soumise à ta confirmation pour la création d’une [fiche pratique](STUDY_CONTRACT.md).

## Premier parcours sur téléphone

1. Active l’extension **Fiches de révision** et choisis le modèle **Économique** de ton compte. Pour un abonnement, autorise aussi son utilisation en arrière-plan auprès du fournisseur.
2. Dans **Réglages → Général → Fiches de révision**, active **Préparer mes révisions automatiquement**. Lis la confirmation et choisis **Activer les révisions automatiques**. Ce réglage personnel est désactivé par défaut et indépendant des fiches pratiques.
3. Continue un cours ou un entraînement. Seuls les nouveaux échanges alimentent la file. Après deux minutes de pause, le serveur peut traiter les messages sauvegardés, même si tu as fermé l’application. Une réponse isolée attend le retour du tuteur. Un échange sans contenu pédagogique exploitable peut ne produire aucune carte.
4. Ouvre **Notions** (`/notions`) pour retrouver les cartes, le message source et les notions du graphe. Les traitements en attente ou en échec y sont signalés. Tu peux modifier ou supprimer les cartes du paquet **Révisions automatiques** dans Fiches de révision.

Sur l’accueil mobile **Aujourd’hui**, le **Programme du jour** affiche les cartes arrivées à échéance, les nouvelles cartes disponibles et les notions à consolider. Sa durée est une estimation globale. Les deux activités se lancent séparément.

- **Réviser 3 min** (`/review?minutes=3`) ouvre les cartes disponibles, tous paquets confondus, ou reprend une séance existante. Pour obtenir de nouveaux exercices si une séance est en pause, choisis **Réviser → Démarrer la révision**.
- **Commencer ma séance** (`/coach`) apparaît quand des exercices sont prêts. Jusqu’à trois notions sont proposées, en priorité celles à retravailler dont l’échéance est atteinte. Utilise **Voir un indice** si nécessaire. **Vérifier ma réponse** affiche le résultat, la solution et l’explication. Le bilan distingue les réponses aidées. Une prochaine leçon peut être suggérée.

Le calcul prévoit trois minutes pour les cartes s’il y en a, exercices de révision compris. Pour le Coach, il ajoute une minute par QCM ou texte à trous et deux minutes par autre exercice. Le Coach peut aussi demander d’expliquer une notion, de répondre librement, de résoudre un problème pratique, d’analyser une situation, de trouver une erreur de code ou de compléter un schéma. Dans le Coach, code et schémas sont du texte, sans exécution.

## Exercices adaptatifs dans Réviser

Au début de chaque nouvelle séance courte (`/review`), le serveur peut préparer des exercices pour **jusqu’à trois cartes automatiques** parmi celles que Flashcards propose de réviser. Il faut avoir activé **Préparer mes révisions automatiquement** et autorisé le modèle **Économique**. **Le chronomètre démarre après la préparation.**

Une pause conserve la question en cours et sa correction si tu l’as déjà affichée. La reprise d’une séance, même ancienne, ne relance pas l’IA. Après un redémarrage du serveur, l’application peut te demander de **Recharger la carte**. La question peut alors changer, sans ajout automatique de note.

### Comment répondre

| Format | Geste | Correction |
| --- | --- | --- |
| QCM de diagnostic | Choisis une seule réponse. | La bonne réponse et son explication apparaissent aussitôt. |
| Calcul | Saisis le nombre seul dans l’unité indiquée. Utilise **±** pour changer de signe, puis **Vérifier ma réponse**. | Le serveur compare les valeurs exactement. `3,30` et `3.3` sont équivalents. |
| Explication libre | Formule ton raisonnement de tête ou à voix haute, puis choisis **Comparer avec la solution**. | Compare toi-même les étapes. Aucun texte à envoyer, aucune note automatique. |

Le format dépend de la notion. Une séance peut contenir un seul format ou plusieurs. Tu peux demander un indice ou toucher un schéma pour l’agrandir. Sur une carte classique, cherche la réponse puis révèle-la.

### Comment la difficulté évolue

**Seule ta note après la correction met à jour l’échéance FSRS.** [Flashcards](../plugins/flashcards/src/backend.cjs) utilise aussi cette note et, pour les QCM et les calculs, la justesse de la réponse pour adapter les prochains exercices de cette carte.

- **Consolidation** après une note **À revoir** ou **Difficile**, ou pendant le réapprentissage. Une réponse fausse déclenche aussi ce niveau, même si tu as choisi **Facile**.
- **Mise en pratique** pour une carte neuve ou quand les résultats sont encore partagés. Tu appliques la notion dans une situation concrète.
- **Défi** après deux rappels notés **Bien** ou **Facile** sur deux jours d’étude distincts, sans erreur ni difficulté entre les deux. L’exercice peut alors combiner des notions du lot.

Seuls les résultats associés à la même question et à la même réponse comptent pour cette progression. Les anciennes notes dont la version de carte est inconnue conservent leur effet sur le calendrier. Le suivi des notions du Coach (`/coach`) reste indépendant.

### Préparation et contrôle

La [préparation](../src/agent/review-variants.ts) utilise jusqu’à deux appels au modèle Économique par lot. Ils peuvent consommer ton quota ou entraîner des frais. Les plafonds du Coach sont séparés.

1. Le modèle reçoit la notion, la question, la réponse et le niveau de chaque carte. Pour limiter les répétitions, il reçoit aussi jusqu’à six [énoncés récents](../src/store/review-variants.ts) par carte et la question de la banque privée si elle existe. Quand un visuel aide à répondre, LearnHarness trace le [schéma](../src/agent/review-diagram.ts) à partir de paramètres contrôlés. En électronique, des [gabarits](../src/agent/review-circuit.ts) représentent un fil idéal, une résistance de tirage avec bouton ou un diviseur de tension. Ces dessins ne simulent pas le circuit.
2. Le même modèle résout les exercices à l’aveugle, sans le corrigé proposé. Il vérifie la cohérence du lot et des schémas. Pour un QCM ou un calcul, les deux réponses doivent concorder. Pour une explication libre, la seconde passe rédige la solution de référence. Une question rejetée laisse place au rappel classique. Ce contrôle ne garantit pas l’exactitude du contenu.

### Banque privée facultative

Chaque profil peut aussi disposer d’une [banque de QCM préparés à la main](../src/server/study/review-quiz.ts). Elle n’est pas nécessaire à la génération. Une carte sans QCM disponible reste utilisable en rappel classique.

Le fichier `$LH_DATA_DIR/study/quiz-bank.json` doit être un fichier ordinaire privé (mode `0600`, sans lien, 2 Mio maximum). Garde-le hors de Git. Chaque clé de `cards` est le SHA-256 en hexadécimal minuscule de `JSON.stringify([question, réponse])` encodé en UTF-8. Utilise les deux textes exacts de la carte d’origine, espaces et casse compris. Pour reproduire la clé de cet exemple fictif avec Node.js, exécute la commande suivante.

```sh
node -e 'console.log(require("node:crypto").createHash("sha256").update(JSON.stringify(["Combien de côtés possède un triangle ?", "Trois."])).digest("hex"))'
```

```json
{
  "version": 1,
  "cards": {
    "0e9535385c3840f6894190caf776c7f9962b9c9d2c9969ffb75aa9570d446b8c": {
      "prompt": "Combien de segments forment le contour de cette figure ?",
      "choices": ["Deux", "Trois", "Quatre"],
      "correctIndex": 1,
      "hint": "Suis le contour jusqu’au point de départ.",
      "explanation": "Les segments AB, BC et CA forment les trois côtés du triangle.",
      "diagram": {
        "alt": "Triangle ABC",
        "height": 140,
        "lines": [[160,25,60,110],[60,110,260,110],[260,110,160,25]],
        "labels": [[160,15,"A"],[50,125,"B"],[270,125,"C"]]
      }
    }
  }
}
```

Prévois 2 à 4 choix distincts. `correctIndex` commence à zéro, avant mélange. Le schéma `diagram` est facultatif. Ses segments `[x1,y1,x2,y2]` et ses libellés centrés `[x,y,texte]` tiennent dans un cadre de largeur 320 et de hauteur comprise entre 80 et 260. Les [limites détaillées](../src/core/study-review.ts) s’appliquent à chaque variante.

## Comprendre les progrès

Dans **Notions**, déplie une notion automatique pour voir tes tentatives, tes réussites sans indice et la prochaine date conseillée. [Le calcul des niveaux](../src/core/coach-plan.ts) utilise les exercices et les erreurs corrigées. Lire une leçon ou noter soi-même une carte ne suffit pas à valider une notion.

| Observation | Estimation | Prochain exercice conseillé |
| --- | --- | --- |
| Première rencontre sans résultat évalué | Découverte | Dès qu’un exercice est prêt |
| Erreur corrigée en cours | À retravailler | Dès qu’une variante est prête |
| Réponse incorrecte ou partielle | À retravailler | Après 24 h |
| Bonne réponse avec indice | En consolidation | Après 24 h |
| Première réussite sans indice | En consolidation | Après 3 jours |
| Deux énoncés différents réussis sans indice à au moins 24 h d’intervalle, sans échec ni aide entre les deux | Solide | Après 7 jours |

Une nouvelle difficulté peut rouvrir une notion solide. Une réponse non évaluée reste une tentative sans modifier le niveau. Ce calendrier est indépendant de celui des cartes FSRS. La disponibilité d’une variante dépend aussi du modèle et du budget restant.

Les notions de même nom sont regroupées entre cours du même profil, en ignorant la casse et les espaces superflus. **Notions étudiées ensemble** signale celles qui partagent un même message source. Le [tuteur](../src/server/study/coach-context.ts) peut recevoir jusqu’à trois indications de niveau et de réussites issues d’autres cours si le nom apparaît dans la demande, le problème, l’étape actuelle ou ses prérequis directs. Cette correspondance par mots peut manquer un synonyme ou confondre deux homonymes. Elle ne transmet pas les anciennes réponses au tuteur et ne valide aucune étape.

## Appels IA et limites

- [La file](../src/server/study/micro-queue.ts) reprend après redémarrage. Chaque lot accepte jusqu’à 64 messages et 128 Kio, avec trois tentatives au maximum. [L’analyse](../src/agent/micro-review.ts) prépare de zéro à six cartes sourcées. L’import conserve les échéances en cas de reprise. Des reformulations d’une même idée peuvent encore donner plusieurs cartes.
- [Le coach](../src/server/study/coach-runtime.ts) utilise les cartes automatiques actives dont la source reste valide. Il prépare une variante après une difficulté, ou à partir de la veille de la prochaine échéance après une réussite. Une seconde requête au même modèle vérifie les exercices proposés et la suggestion de leçon. Cette vérification ne garantit pas l’exactitude pédagogique.
- Par profil et par jour UTC, le coach réserve au maximum **quatre lots de trois notions** et **douze corrections IA**. Une réservation compte même en cas d’échec. Ces plafonds excluent l’analyse initiale des cartes, le chat et les fiches pratiques. Chaque appel peut consommer du quota ou entraîner des frais.
- Dans **Réviser**, la correction ne déclenche aucun appel IA. Dans le **Coach**, les QCM sont corrigés localement et les autres réponses écrites peuvent être envoyées au modèle pour correction. Si le quota est épuisé ou la correction indisponible, la solution préparée reste consultable avec la mention **Réponse non évaluée**.
- Désactiver la préparation automatique interrompt les travaux IA concernés et la transmission d’indications entre cours. Les cartes déjà importées sont conservées. Modifier ou retirer une carte peut rendre ses anciens exercices et résultats inapplicables.

## Rappels facultatifs

Dans **Réglages → Général → Rappels de révision → Configurer les rappels**, choisis tes jours, ton fuseau, l’horaire et les plages silencieuses. Active les notifications sur chaque appareil. Sur iPhone, ouvre d’abord l’application depuis l’écran d’accueil. Voir le [guide PWA](PWA.md).

Une suggestion d’heure peut apparaître si une même demi-heure revient sur au moins trois jours distincts parmi les 50 dernières séances de révision des 30 derniers jours, sans égalité en tête. L’horaire ne change qu’après ton choix et son enregistrement.

Un exercice prêt ouvre la séance du jour. Sinon, une carte échue ou nouvelle disponible dans la limite du paquet permet un rappel vers les cartes. Le plafond est d’un rappel planifié par appareil et par jour local. Le message reste générique par défaut. **Afficher la notion sur l’écran verrouillé** permet d’inclure son titre pour les exercices sur les appareils de ce profil. Les réponses et erreurs restent privées. L’envoi ne nécessite aucun appel IA.

## Essayer sur un profil local isolé

Depuis la [configuration de développement](LOCAL_SETUP.md), avec la version Node de `.nvmrc` et les extensions installées, exécute ces commandes dans l’ordre.

```sh
npm run build
node scripts/build-server.mjs
LH_COACH_DEMO=1 npm run mobile:qa:serve
```

Ouvre l’adresse locale affichée dans une fenêtre étroite. Le [profil fictif](../tests/mobile-e2e/coach-demo.ts) contient trois notions d’électronique et trois QCM. Une erreur sur la loi d’Ohm remonte à deux jours. Essaie la variante du jour, puis vérifie la prochaine échéance dans **Notions**. Arrête le serveur et relance la dernière commande pour retrouver une démonstration neuve.

Cette démo utilise un modèle simulé, sans compte personnel. Le [test d’intégration](../tests/coach-integration.test.ts) vérifie la reprise, le consentement et le retrait des sources. Le [test mobile](../tests/mobile-e2e/coach.spec.ts) couvre le parcours interactif. La qualité des exercices avec le modèle réel et la réception sur téléphone physique restent à vérifier séparément.
