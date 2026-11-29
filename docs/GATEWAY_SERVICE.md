# Service de la passerelle

La passerelle utilise une unité ciblée `learnharness-gateway.service`, comme les
runtimes pédagogiques. Docker conserve `restart: no` ; systemd contrôle la
reprise. Un arrêt de sauvegarde interrompu ne doit donc pas laisser le conteneur
en état Docker `unless-stopped` au prochain démarrage.

Cette unité dépend de Docker. Docker ne requiert pas la réussite de LearnHarness :
aucun `RequiredBy=docker.service` ni redémarrage global n’est ajouté.

`gateway-prepare.sh` vérifie le nom exact du conteneur, ses étiquettes, son image,
sa commande, son utilisateur non privilégié, sa politique de redémarrage et son
réseau hôte. Il exige uniquement les deux montages connus : comptes en lecture
seule et état de sessions en lecture/écriture. Il refuse les profils pédagogiques,
les sockets Docker, les capacités ajoutées et les variables inattendues. Aucun
contenu de configuration privée n’est imprimé lors d’un refus.

Le processus de l’image approuvée écoute explicitement sur `127.0.0.1:4110`
dans `gateway/server.mjs`. Le contrôle préalable vérifie sa commande et ses
paramètres ; l’écoute effective doit aussi être vérifiée après migration.

Le contexte de construction minimal inclut explicitement `public/learning-sw.js`,
en plus du manifeste et des icônes. La prochaine image de la passerelle prévoit
le chemin public exact `/learning-sw.js` pour ce worker de confiance ; aucun répertoire public
supplémentaire n’est ouvert. Après déploiement de l’image correspondante,
vérifier ce chemin et la protection des autres scripts avant de déclarer les
notifications disponibles.

## Migration administrative explicite

Installer les scripts et l’unité pendant une fenêtre coordonnée, après fermeture
des éventuels workflows OAuth. Aucune commande de publication n’installe
silencieusement une unité ou ne redémarre Docker.

Depuis `/var/www/learnharness`, avec une version déjà construite et les fichiers
`deploy/` approuvés :

```sh
sudo -n install -o root -g root -m 644 deploy/learnharness-gateway.service /etc/systemd/system/learnharness-gateway.service
sudo -n systemd-analyze verify /etc/systemd/system/learnharness-gateway.service
sudo -n systemctl daemon-reload
sh deploy/migrate-gateway-service.sh
```

La migration reprend la version active existante, sans construire ni choisir une
autre image. Elle peut recréer l’ancien conteneur Compose ; aucune donnée de compte
ou de session n’est supprimée. Elle vérifie l’identité exacte de l’ancienne
passerelle avant de l’arrêter. Les verrous de version puis de déploiement couvrent
la migration ; aucun runtime pédagogique n’est redémarré.

En cas d’échec, seule la passerelle vérifiée est laissée arrêtée, avec son état
privé conservé. Corriger le diagnostic puis relancer cette même commande. La
migration ne revient pas automatiquement à une politique Docker qui contournerait
le contrôle préalable de systemd.

Les activations de versions suivantes arrêtent l’unité de passerelle, créent le
conteneur sans le démarrer directement avec Compose, puis activent son unité et
attendent son état sain. En cas d’échec, le mécanisme existant réactive les images
précédentes.

## Vérifications et sauvegardes

```sh
systemctl is-active learnharness-gateway.service
systemctl is-enabled learnharness-gateway.service
docker inspect learnharness-account-gateway --format '{{.HostConfig.RestartPolicy.Name}} {{.State.Health.Status}}'
sudo -n ss -lntp 'sport = :4110'
journalctl -u learnharness-gateway.service --no-pager -n 30
```

L’adresse d’écoute attendue est `127.0.0.1:4110`, jamais `0.0.0.0:4110` ni une
adresse publique. Rejouer ensuite le vérificateur HTTPS sans exposer de cookie
ou de mot de passe dans les logs.

Les contrôles d’admission et le cycle de migration sont testables sans Docker ni
systemd réels, avec des fixtures synthétiques :

```sh
python3 -B -m unittest discover -s deploy/tests -p test_gateway_service.py -v
```

Pour la pause de sauvegarde, employer `systemctl stop` puis `systemctl start`
uniquement si l’unité était active avant la pause. Ne pas appeler `disable`, ni
arrêter directement le conteneur sous une unité `Restart=always`. La passerelle
ne reçoit aucun socket Docker pour effectuer ces opérations.
