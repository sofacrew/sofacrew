# Sofacrew

[English](README.md)

**Regardez vos propres vidéos ensemble, en synchro, avec des amis qui n'ont besoin que d'un lien.**

Sofacrew est un lecteur vidéo synchronisé et auto-hébergé. Vous déposez des fichiers vidéo dans un dossier, Sofacrew les prépare une fois pour toutes, puis vous ouvrez une *room* : chacun regarde dans son navigateur, et lecture, pause et sauts sont partagés. Les invités n'ont aucun compte à créer et rien à installer.

> **État : début de projet (0.x).** Il fonctionne bien pour son auteur et il est couvert par une large suite de tests, mais il n'a tourné que sur très peu de machines. Attendez-vous à des aspérités et lisez les [limites](#limites-connues) avant de vous y fier.

![La console de Sofacrew : la bibliothèque rangée par série, avec les boutons d'encodage et de room](docs/images/console.png)

![Une room : la vidéo avec ses sous-titres et un bouton Skip intro, les spectateurs, la liste d'épisodes et le journal de la room](docs/images/room.png)

*Les captures utilisent des séries inventées et des vidéos synthétiques. L'interface y est en anglais ; elle s'affiche en français selon la langue du navigateur.*

## À quoi ça sert, et à quoi ça ne sert pas

Sofacrew est fait pour **une poignée d'amis qui regardent leurs propres fichiers ensemble**. Il lit des fichiers vidéo que vous mettez sur votre propre machine, pour les personnes que vous invitez par un lien.

Ce n'est pas un service de streaming : il ne fournit aucun contenu, n'a pas de catalogue, ne cherche, ne télécharge et n'indexe rien, et n'est pas fait pour être ouvert au public. Ne regardez et ne partagez que ce que vous avez le droit de partager.

## Pourquoi Sofacrew

- **Un lien suffit aux invités.** Pas de compte sur votre serveur, pas d'application à installer, pas de fichier identique à avoir chez soi. Le lien d'une room porte son propre jeton et ouvre les épisodes de cette room, rien d'autre.
- **Sans saccade, par construction.** Les fichiers sont transcodés une fois, à l'avance, en HLS. Rien n'est jamais transcodé à la volée pendant que des gens regardent.
- **Plusieurs pistes audio, de vrais sous-titres.** Chaque piste audio source devient sa propre rendition HLS : chacun change de piste pendant la lecture. Les sous-titres ASS sont rendus avec leur style d'origine et leurs polices embarquées ([JASSUB](https://github.com/ThaUnknown/jassub)) ; chaque spectateur choisit **sa** piste audio et **ses** sous-titres, seule la position de lecture est partagée.
- **Une console d'hôte.** Bibliothèque rangée par série, suivi nouveau/vu, mode Playlist qui enchaîne des épisodes de plusieurs séries, ajout d'épisodes à une room en cours, verrouillage d'une room, exclusion d'un spectateur.
- **Soigné côté sécurité.** Mot de passe hôte protégé contre la force brute, jetons par room, entrées et chemins validés, couches HTTP et WebSocket durcies. Voir [Sécurité](#sécurité).
- **Interface en anglais et en français**, choisie d'après la langue du navigateur (on change à tout moment avec les boutons `EN | FR`).

## Prérequis

- [Node.js](https://nodejs.org/) 20 ou plus récent (une version LTS actuelle, de préférence)
- [ffmpeg et ffprobe](https://ffmpeg.org/) dans votre `PATH`
- Un encodeur vidéo : Sofacrew essaie NVIDIA (`h264_nvenc`), AMD (`h264_amf`), Intel Quick Sync (`h264_qsv`) et VAAPI sous Linux (`h264_vaapi`), puis retombe sur `libx264` en logiciel, qui marche partout mais va moins vite. `npm run doctor` montre ce que votre ffmpeg propose.

## Démarrage rapide

Commencez par récupérer le code :

```
git clone https://github.com/sofacrew/sofacrew.git
cd sofacrew
```

**Avec Docker** (recommandé sous Linux, sur un NAS ou un serveur) :

```
cp .env.example .env          # mettez SOFACREW_MEDIA sur le dossier de vos vidéos
docker compose up -d
```

Il n'y a pas d'image toute prête : le premier démarrage la construit sur votre machine, ce qui prend quelques minutes. Ouvrez ensuite <http://localhost:8080>. Au premier démarrage, Sofacrew génère un mot de passe hôte solide et l'enregistre dans le volume de configuration : lisez-le avec `docker compose exec sofacrew cat config/config.json` (ou renseignez `SOFACREW_HOST_PASSWORD` dans `.env` avant de démarrer). Dans Docker, l'encodage utilise l'encodeur logiciel, qui marche partout ; pour utiliser un GPU sous Linux, voir les commentaires de `compose.yaml`.

**Sans Docker :**

```
./start.sh        # Linux et macOS (sous Windows : double-clic sur start.bat)
```

La première fois, le script installe les dépendances et lance le doctor (ci-dessous). Vous pouvez aussi le faire à la main : `npm install`, puis `npm start`. Ouvrez ensuite <http://localhost:8080>. Au premier démarrage, Sofacrew génère un mot de passe hôte solide et l'enregistre dans `config/config.json` (champ `hostPassword`) : ouvrez ce fichier pour le lire, ou mettez-y le vôtre.

Laissez le terminal ouvert pendant la séance : le fermer arrête Sofacrew.

**Vérifiez votre installation** avec `npm run doctor` : il contrôle Node.js, ffmpeg, quels encodeurs vidéo fonctionnent vraiment sur votre machine, les dossiers, la place disque, le port et les réglages du mot de passe, et dit quoi corriger. Son rapport ne contient ni mot de passe ni jeton : vous pouvez le coller dans un ticket.

## Utilisation

1. **Ajouter des vidéos.** Déposez des fichiers dans `media/` (`.mkv`, `.mp4`, `.mov`, `.avi`, `.webm` ; les sous-dossiers sont acceptés). Ils apparaissent tout de suite dans la console, marqués *non encodé*.
2. **Transcoder.** `Encoder` sur une ligne, `Encoder les nouveaux` ou `Tout transcoder`. Rien ne se transcode tout seul : vous décidez quoi et quand. La progression s'affiche en direct et un traitement peut être annulé.
3. **Créer une room.** `Créer une room` sur un fichier prêt, ou le bouton violet `Playlist` pour cocher des épisodes (de séries différentes si vous voulez), les ordonner avec les flèches et laisser la room les enchaîner. Sofacrew copie dans le presse-papiers une invitation prête à coller : `Viens regarder avec moi Moonfall S01E07 sur Sofacrew : <lien>`. Si le premier épisode était déjà entamé, la room reprend là où vous vous étiez arrêtés.
4. **Compléter les épisodes encodés.** `Compléter` ajoute, sans ré-encoder, les aperçus de timeline et les chapitres qui manquent.
5. **Ajouter des épisodes à une room en cours** (onglet *Rooms actives*) : la même fenêtre que la Playlist, où les épisodes déjà dans la room sont grisés, avec le choix `À la fin de la room` ou `Juste après l'épisode en cours`. La lecture n'est jamais interrompue.
6. **Garder la main sur une room** : chaque spectateur a un bouton `Exclure`, et `Verrouiller` empêche tout nouvel arrivant d'entrer (`Déverrouiller` rouvre la porte). Ceux qui étaient dans la room **au moment où vous verrouillez** restent admis, même s'ils se reconnectent. Verrouillez quand tout le monde est là.
7. **Fermer une room** : les spectateurs encore dedans sont prévenus que l'hôte l'a fermée, et leur page ne tente plus de se reconnecter.

La console range les fichiers par série. Un fichier déposé depuis moins de 3 jours et pas encore vu porte le badge **NOUVEAU** ; un épisode vu (à la main, ou quand une room a atteint 90 % de sa durée) est grisé. `Libérer le cache des vus` supprime le cache transcodé des épisodes vus d'une série ; les fichiers sources ne sont jamais touchés.

Dans le lecteur : survol de la timeline avec l'image de l'instant, chapitres, `Passer l'intro`, épisode suivant avec compte à rebours de 8 s (annulable pour toute la room), et journal de la room à droite (arrivées, pauses, sauts) avec le nom choisi par chacun.

**Ce que valent l'exclusion et le verrouillage.** Sofacrew n'a pas de comptes : un spectateur est reconnu par une clé tirée au hasard et gardée dans son navigateur. Exclure bloque cette clé ; quelqu'un de déterminé peut vider le stockage de son navigateur et revenir avec le même lien. **Le verrouillage est la vraie barrière** (une clé inconnue est refusée) ; l'exclusion règle le cas courant d'un invité qu'on veut voir partir. Le lien d'une room n'est volontairement jamais changé en cours de séance : cela couperait la lecture de tout le monde.

### Profil : nom, bordure, icône

La pastille en haut de la page ouvre une petite fenêtre : votre nom, une **couleur de bordure** (8 au choix, ou *Auto*) et une **icône** à la place des deux lettres par défaut (128 icônes génériques en quatre rubriques). Vous pouvez aussi utiliser **votre propre image** : elle est réduite à 96 px dans votre navigateur, re-vérifiée par le serveur, gardée en mémoire seulement le temps de la room, et montrée uniquement aux spectateurs de cette room. Le choix est retenu dans votre navigateur, sans compte. Le serveur n'accepte que des identifiants pris dans les listes fixes de `client/js/profile.js`, jamais une valeur libre. Sofacrew ne fournit aucun personnage existant ; si vous choisissez une image à vous, c'est votre fichier et votre responsabilité.

### Raccourcis clavier

Ils marchent partout dans la page sauf dans le champ du nom, et ne prennent jamais une combinaison avec Ctrl, Alt ou Cmd.

| Touche | Action |
|---|---|
| `Espace` ou `K` | Lecture / pause |
| `←` / `→` | Reculer / avancer de 5 s |
| `J` / `L` | Reculer / avancer de 10 s |
| `↑` / `↓` | Volume +5 % / −5 % (propre à chaque spectateur) |
| `M` | Couper / remettre le son |
| `F` | Plein écran |
| `C` | Sous-titres oui / non (remet la dernière piste choisie) |
| `T` | Taille du lecteur (réduit, agrandi, pleine fenêtre) |
| `N` | Épisode suivant |
| `0` à `9` | Sauter à 0 %, 10 %... 90 % de l'épisode |

Les sauts, les pourcentages, la lecture et l'épisode suivant sont partagés avec la room comme n'importe quelle action ; le volume, le muet, les sous-titres et la taille restent locaux. Les touches sont lues d'après ce qu'elles écrivent, donc AZERTY et les autres dispositions fonctionnent ; les flèches du pavé numérique marchent avec Verr Num éteint.

## Configuration

Sofacrew fonctionne sans fichier de configuration. Pour changer quelque chose, copiez l'exemple et éditez-le :

```
cp config/config.example.json config/config.json     # sous Windows : copy config\config.example.json config\config.json
```

Le **mot de passe hôte** protège la console. Si vous n'en choisissez pas, un mot de passe aléatoire est généré au premier démarrage et enregistré dans `config/config.json`. Pour choisir le vôtre, mettez-le dans ce fichier (`"hostPassword"`) ou dans la variable d'environnement `SOFACREW_HOST_PASSWORD`, avec au moins 12 caractères. Le mot de passe n'est jamais écrit dans les journaux, et il n'existe aucun mot de passe par défaut.

Les dossiers et les réglages peuvent aussi venir de variables d'environnement, qui l'emportent sur le fichier : `SOFACREW_MEDIA_DIR`, `SOFACREW_CACHE_DIR`, `SOFACREW_DATA_DIR`, `SOFACREW_POSTERS_DIR`, `SOFACREW_HOST_PASSWORD`, `SOFACREW_PORT`, `SOFACREW_HOST`. Deux autres comptent dans des montages particuliers : `SOFACREW_TRUST_PROXY` (quel proxy peut indiquer l'adresse du visiteur, `loopback` par défaut) et `SOFACREW_VAAPI_DEVICE` (le périphérique de rendu VAAPI sous Linux, `/dev/dri/renderD128` par défaut). Les tests s'en servent pour démarrer un vrai serveur sur des dossiers temporaires.

Le `compose.yaml` fourni met `SOFACREW_TRUST_PROXY` à `loopback, uniquelocal`, parce que le proxy Caddy est un autre conteneur sur un réseau privé. C'est sûr tant que le port reste publié sur `127.0.0.1` (c'est le cas par défaut) : quiconque pourrait atteindre ce port directement pourrait falsifier l'adresse du visiteur et contourner le verrouillage après 10 mots de passe erronés. Si vous publiez un jour le port sur une autre adresse, mettez plutôt dans `SOFACREW_TRUST_PROXY` l'adresse du proxy lui-même.

Par défaut Sofacrew n'écoute que sur `127.0.0.1`. Pour l'ouvrir aux autres machines de votre réseau local sans reverse proxy, mettez `"host": "0.0.0.0"` (HTTP clair : seulement sur un réseau de confiance).

### Où vont les fichiers

| Dossier | Contenu | Suivi par git |
|---|---|---|
| `media/` | vos fichiers vidéo source | non |
| `cache/` | sorties transcodées (HLS, sous-titres, polices, aperçus) | non |
| `data/` | vos données : épisodes vus, positions de reprise, rooms en cours (jetons en clair, comme le mot de passe) | non |
| `posters/` | affiches de séries posées à la main | non |
| `config/config.json` | votre configuration réelle, avec le mot de passe | non |

### Affiches de séries

Une affiche apparaît à côté du titre de la page lecteur, dans l'en-tête de chaque série de la console et dans la fenêtre Playlist. Sofacrew ne va jamais les chercher sur internet : déposez une image dans `posters/`, nommée comme la série (`Moonfall.jpg` ; casse et ponctuation libres). Une image n'est jamais servie telle quelle : elle est lue, vérifiée (vraie image JPEG, PNG ou WebP, 600 Ko au plus, jamais un SVG), copiée dans le cache, et c'est la copie qui est envoyée. Un jeton de room ne donne accès qu'aux affiches des séries de SA room.

## Joindre vos amis

En local, <http://localhost:8080> suffit. Pour regarder avec des gens ailleurs, ils doivent pouvoir joindre votre serveur en HTTPS. Trois voies réalistes, de la plus simple à la plus technique :

1. **Un réseau privé (VPN).** Des outils comme Tailscale ou WireGuard mettent tout le monde sur un réseau privé ; rien n'est ouvert sur internet. Ça marche même derrière un CGNAT. Les invités installent le VPN.
2. **Redirection de ports avec un nom de domaine.** Redirigez les ports 80 et 443 de votre box vers votre machine, faites pointer un nom de domaine (un nom DNS dynamique gratuit convient) sur votre IP publique, et placez devant Sofacrew un reverse proxy avec HTTPS automatique. Un `Caddyfile` est fourni : il lit votre nom dans la variable d'environnement `SOFACREW_DOMAIN` et relaie vers `localhost:8080`. Avec Docker, renseignez `SOFACREW_DOMAIN` dans `.env` et lancez `docker compose --profile public up -d` : cela démarre Caddy à côté de Sofacrew, avec des certificats automatiques.
3. **Un relais sur un petit VPS.** Si votre fournisseur ne vous donne pas d'IPv4 publique (le CGNAT est courant en mobile et sur certaines fibres), un tunnel vers un petit serveur qui fait le HTTPS est la réponse habituelle. Attention au trafic inclus chez l'hébergeur : c'est de la vidéo.

Quelle que soit la voie, choisissez d'abord un mot de passe hôte solide : il protège la console. Vos invités n'en ont jamais besoin, seul le lien de room leur sert. Le **[guide d'hébergement](docs/hosting.fr.md)** détaille chaque voie pas à pas, avec quoi vérifier quand ça ne marche pas. Les box et les fournisseurs diffèrent beaucoup : il est écrit au mieux, et seule la deuxième voie a été essayée pour de vrai par l'auteur.

## Sécurité

- Le mot de passe hôte ne voyage que dans l'en-tête `x-host-password`, jamais dans une URL. Les échecs sont limités (10 par IP sur 10 minutes, puis `429`).
- La console ne garde le mot de passe hôte que le temps de l'onglet du navigateur. Cochez *Se souvenir de moi sur cet appareil* pour le garder après un redémarrage du navigateur : ne le faites que sur une machine de confiance, car quiconque peut ouvrir ce profil de navigateur peut le lire.
- Le jeton d'une room ouvre les fichiers des épisodes de SA room et rien d'autre ; une room verrouillée ou un navigateur exclu n'obtient ni page, ni média, ni affiche.
- Les entrées sont validées à chaque frontière : messages WebSocket, requêtes HTTP, et chaque chemin de fichier dérivé d'une entrée utilisateur (path traversal).
- Durcissement WebSocket : limites de taille et de débit, nettoyage des connexions fantômes par ping/pong, une trame malformée ne peut pas arrêter le serveur.
- Les erreurs répondent par un JSON générique, jamais une pile d'appels. Aucun secret n'est écrit dans les journaux.
- Les actions destructrices (suppression d'un cache, fermeture forcée d'une room, exclusion) sont journalisées.

Vous avez trouvé quelque chose ? Merci de le signaler en privé plutôt que dans un ticket public : voir [SECURITY.md](SECURITY.md).

## Limites connues

- Un redémarrage du serveur ne tue pas les rooms (elles sont sauvegardées dans `data/rooms.json`) : les liens restent valables et les pages se reconnectent toutes seules, mais la lecture reprend **en pause**. Une room restée vide plus de 15 minutes est supprimée.
- Une seule qualité vidéo, pas de bitrate adaptatif : une connexion trop faible bufferise au lieu de baisser la qualité.
- Les sous-titres image (PGS/VobSub) sont ignorés ; seuls les sous-titres texte (ASS/SRT) sont extraits.
- Safari/iOS lit le HLS nativement : la vidéo et les sous-titres devraient fonctionner, mais le sélecteur de piste audio de ce chemin n'a jamais été essayé sur un vrai appareil.
- Le mobile n'est pas une priorité : le panneau de la room (journal, épisodes) disparaît sous 900 px de large et rien n'a été fait de spécifique pour le tactile.
- L'encodage matériel (NVIDIA, AMD, Intel Quick Sync, VAAPI sous Linux) est détecté par un vrai encodage d'essai, mais seul AMD a tourné sur du vrai matériel jusqu'ici ; les autres ne sont pas testés. Si aucun ne marche, Sofacrew retombe sur l'encodeur logiciel, plus lent.
- De vraies vidéos n'ont été lues que sous Windows jusqu'ici. La suite de tests passe aussi sous Linux (Debian, avec Node 20 et 24) et l'image Docker a été construite et lancée sur Docker Desktop ; macOS et la plupart des cartes graphiques ne sont pas testés.

## Tests

`npm test` lance la suite Vitest, dont un test de fumée qui démarre un **vrai** serveur sur des dossiers temporaires (authentification, verrou par IP, chemins, jetons de room, erreurs sans pile d'appels, nettoyage au démarrage, rooms qui survivent à un redémarrage). Le transcodage et la lecture ne se vérifient que par un vrai passage sur un vrai fichier vidéo, ce que fait `tools/docker-smoke.sh` pour l'image Docker (une vidéo synthétique, un vrai encodage, les listes de lecture, les contrôles de jeton). L'intégration continue lance la suite sous Linux, Windows et macOS, le contrôle Docker, CodeQL et un audit des dépendances.

## Contribuer et obtenir de l'aide

- [CONTRIBUTING.md](CONTRIBUTING.md) : comment s'installer, les règles du code, ce qui correspond au projet (en anglais).
- [SUPPORT.md](SUPPORT.md) : comment obtenir de l'aide (commencez par `npm run doctor`).
- [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md), [SECURITY.md](SECURITY.md), [CHANGELOG.md](CHANGELOG.md).

## À propos de ce projet

Sofacrew a été conçu et dirigé par son auteur, et écrit avec l'aide d'un assistant IA (Claude, d'Anthropic). Tout a été relu et éprouvé plutôt que cru sur parole : la suite de tests, des essais sur de vrais fichiers vidéo, et des tests de mutation (casser volontairement une protection pour vérifier qu'un test échoue). Cela n'en fait pas un projet sans défaut, d'où le statut *début de projet* ci-dessus.

Il est maintenu quand le temps le permet. Les rapports de bug avec les étapes pour les reproduire sont les bienvenus ; les réponses peuvent être lentes.

## Licence

Sofacrew est publié sous [licence MIT](LICENSE). Il s'appuie sur des paquets tiers dont les licences sont listées dans [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). À savoir : le moteur de sous-titres (JASSUB) est sous LGPL et contient un polyfill sous GPL-3.0, et il est servi tel quel aux navigateurs de vos spectateurs à côté des scripts MIT de Sofacrew. Pour faire tourner Sofacrew avec vos amis, cela ne change rien ; si vous redistribuez un ensemble qui l'inclut, lisez ce fichier.
