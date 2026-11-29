# Préparer les clés et la configuration depuis le Mac

Ces outils sont un **prototype alternatif non retenu** : l’utilisateur a choisi
la sauvegarde globale existante, sans chiffrement supplémentaire. Son audit est
en cours, sans couverture ni restauration LearnHarness encore prouvées. Voir
[BACKUP_RESTORE.md](BACKUP_RESTORE.md).

Aucune clé de production ni configuration n’a été créée. Le générateur ne fait
aucun transfert et n’active aucun service ; les commandes suivantes restent une
référence technique inactive, pas une décision utilisateur en attente.

## Clé dédiée, uniquement sur le Mac

`deploy/mac-backup-setup.py keygen` refuse toute plateforme autre que macOS. Il
utilise un nouveau trousseau GPG dédié, sans lire le trousseau personnel. Il crée
un dossier au nom `.env.*`, en mode `0700`, contenant :

| Sortie | Contenu et permissions |
| --- | --- |
| `gnupg/` | Trousseau dédié, dossier `0700` |
| `publickey.asc` | Export public ASCII, fichier `0600` ; seul export transmissible au serveur |
| `secretkey.asc` | Export privé ASCII, fichier `0600` ; reste uniquement sur le Mac |
| `fingerprint.json` | Empreinte complète, expiration explicite et mode de protection, fichier `0600` |

La clé est RSA 3072 bits, destinée au chiffrement. L’expiration n’a aucun défaut :
`--expires` exige soit une durée GPG telle que `1y`, soit une date ISO future,
soit `0` pour une absence d’expiration choisie explicitement. Ces formes décrivent
les options ; elles ne sélectionnent pas une politique de production.
Le mode batch et l’entrée de phrase par descripteur suivent le
[manuel officiel GnuPG](https://www.gnupg.org/documentation/manuals/gnupg/OpenPGP-Key-Management.html).

Le mode de garde est également obligatoire :

- `--passphrase-stdin` reçoit une phrase non vide par un pipe privé. Le terminal
  avec écho est refusé. La phrase passe au processus GPG par son entrée standard,
  jamais par ses arguments, un journal ou un fichier temporaire.
- `--unprotected-private-key` accepte explicitement un export privé sans phrase.
  Ce choix n’est jamais implicite.

Le dossier doit être nouveau, à un chemin absolu canonique dont le parent existe
et n’est pas modifiable par d’autres utilisateurs. Aucun fichier ou dossier
existant n’est remplacé. Les noms `.env.example` et `.env.*.example` sont refusés,
car les exceptions Git de ces exemples ne conviennent pas à des secrets. Sur
macOS, employer le chemin réel plutôt qu’un alias tel que `/tmp`.

Après validation des choix, commencer par la simulation avec les valeurs retenues :

```sh
python3 deploy/mac-backup-setup.py keygen \
  --directory "$BACKUP_MAC_KEY_DIRECTORY" \
  --expires "$BACKUP_KEY_EXPIRATION" \
  --passphrase-stdin --dry-run
```

La simulation ne lit pas la phrase et ne lance aucune commande GPG. Pour une
génération protégée effective, un opérateur peut fournir l’entrée via un petit
wrapper utilisant `getpass`, après avoir fixé ses chemins et son expiration :

```python
import getpass
import subprocess

# Ces trois valeurs doivent provenir des choix explicitement validés.
script = "/CHEMIN_CANONIQUE/learn/deploy/mac-backup-setup.py"
directory = "/CHEMIN_CANONIQUE/learn/.env.NOM_VALIDE"
expiration = "EXPIRATION_VALIDEE"
phrase = getpass.getpass("Phrase de protection de la clé : ")
subprocess.run(
    ["python3", script, "keygen", "--directory", directory,
     "--expires", expiration, "--passphrase-stdin"],
    input=(phrase + "\n").encode(), check=True,
)
```

Le générateur ferme seulement l’agent GPG de ce trousseau dédié après les exports.
En cas d’échec géré, il retire le nouveau dossier qu’il a créé. Une interruption
brutale peut laisser un dossier partiel privé : il doit être inspecté localement,
sans jamais en transférer le contenu au serveur. Il ne ferme pas l’agent
du trousseau personnel. Une seconde garde de la clé privée reste une décision
séparée ; sans cette clé, les archives chiffrées ne pourront pas être restaurées.

## Configuration serveur rendue en fichier privé

La commande `render-server-config` produit seulement un nouveau JSON local
`.env.*`, en mode `0600`. Elle ne se connecte pas au serveur et n’importe aucune
clé. Elle exige tous les champs du moteur, sans compléter les choix manquants :

```sh
python3 deploy/mac-backup-setup.py render-server-config \
  --output "$BACKUP_SERVER_CONFIG_STAGING" \
  --destination "$BACKUP_SERVER_DESTINATION" \
  --recipient-fingerprint "$BACKUP_PUBLIC_FINGERPRINT" \
  --gnupg-home "$BACKUP_SERVER_PUBLIC_KEYRING" \
  --keep-daily "$BACKUP_KEEP_DAILY" \
  --keep-weekly "$BACKUP_KEEP_WEEKLY" \
  --max-bytes "$BACKUP_MAX_BYTES" \
  --min-free-bytes "$BACKUP_MIN_FREE_BYTES" \
  --max-restore-bytes "$BACKUP_MAX_RESTORE_BYTES" \
  --timeout-seconds "$BACKUP_TIMEOUT_SECONDS" \
  --dry-run
```

Les variables de cet exemple n’ont aucune valeur prédéfinie. Retirer `--dry-run`
écrit le fichier de staging seulement après validation des paramètres. Le schéma
correspond exactement à `deploy/backup-config.example.json`, avec `root` fixé
littéralement à `/var/www/learnharness`. Les chemins serveur sont vérifiés comme
chemins POSIX ; ils ne sont pas résolus sur le filesystem du Mac, où `/var` est
un alias. Leur existence, les permissions et l’absence de clé privée dans le
trousseau serveur seront contrôlées par le moteur serveur lors de son dry-run.

L’installation administrative ultérieure doit transférer **uniquement** l’export
public et la configuration approuvée. Ne jamais envoyer `secretkey.asc` ni le
dossier `gnupg/`. La copie optionnelle des sauvegardes vers le Mac est un autre
outil : elle récupère des archives chiffrées et n’a besoin d’aucune clé de
déchiffrement, clé IA ou connexion OAuth.

## Vérification sans clé de production

```sh
python3 -B -m unittest discover -s deploy/tests -p test_mac_backup_setup.py -v
```

Ces tests utilisent un faux GPG et des dossiers temporaires privés. Ils vérifient
les permissions, les choix obligatoires, les échecs et le nettoyage ciblé,
l’absence de phrase en arguments, les sorties sans contenu sensible, le refus
des plateformes serveur, l’absence d’écrasement et le schéma exact du moteur.
Aucune clé de production n’est produite et aucune installation n’est exécutée.
