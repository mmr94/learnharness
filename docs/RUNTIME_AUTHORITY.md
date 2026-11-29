# Autorité du compte dans son runtime

Chaque runtime reçoit uniquement le sous-répertoire d’autorité de son compte :

```text
hôte : /var/www/learnharness/gateway-state/account-status/<id>/
conteneur : /account-status/  (lecture seule)
```

La passerelle est seule responsable de `.env.authority.json`. Elle remplace ce
fichier atomiquement, avec un rafraîchissement toutes les cinq secondes et une
expiration de trente secondes. Le runtime reçoit `LH_ACCOUNT_ID=<id>` et
`LH_ACCOUNT_AUTHORITY_FILE=/account-status/.env.authority.json`.

Cette autorité est éphémère : ce n’est ni une clé IA ni un cookie de session. La
passerelle n’accède pas aux profils pédagogiques ou aux credentials IA. Le runtime
ne monte jamais le parent `gateway-state`, les sessions, les handoffs ou les
répertoires des autres comptes. Le montage porte sur le dossier du compte, pour
que les remplacements atomiques du fichier restent visibles.

Le provisioning prépare les dossiers privés en mode `0700`, appartenant à
l’UID 1000, sans créer de faux fichier d’autorité. Un démarrage sans fichier émis
est possible ; le worker applicatif doit attendre une autorité valide avant tout
envoi. Le worker s’exécute dans le processus applicatif : l’arrêt de son unité
arrête aussi les envois.

## Admission et migration

`runtime-admission.py` fournit des contrôles administratifs testables. Son CLI
utilise uniquement `/var/www/learnharness` ; il n’accepte pas un profil, un chemin
d’autorité ou une racine fournis par le navigateur. Les identifiants sont des
labels DNS canoniques de un à 63 caractères.

Avant démarrage, `runtime-prepare.sh` valide le conteneur exact, son étiquette,
l’image prévue, l’utilisateur, le réseau, les protections Linux, le port loopback,
les deux montages attendus et l’environnement propre au compte. Il contrôle aussi
le descripteur privé et les chemins sans liens symboliques. Le garde réseau est
ensuite appliqué avant `docker start -a` par l’unité existante.

Un conteneur de l’ancienne configuration, sans montage d’autorité ou sans ces
variables, est refusé par la nouvelle admission. Il faut donc coordonner la
création des dossiers, la recréation Compose et l’installation du nouveau contrôle
avant le prochain redémarrage. Cette modification de code n’effectue aucune
migration ou opération serveur automatiquement. Les réglages et le marqueur
d’initialisation des plugins du profil existant sont conservés.

## Sauvegarde et restauration

Les fichiers d’autorité expirables doivent être exclus des sauvegardes ou effacés
à la restauration, comme les anciens cookies de sessions et les handoffs. Une
nouvelle autorité doit venir de la passerelle active et du registre courant ; elle
ne doit jamais être inventée à partir d’une archive. Les connexions IA restent
dans le profil indépendant de leur compte.
