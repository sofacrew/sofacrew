# Joindre vos amis

[English](hosting.md)

Sofacrew tourne sur une seule machine, l'**hôte**. Pour qu'un ami puisse regarder, son navigateur doit pouvoir la joindre. Ce guide aide à choisir une voie, puis la détaille.

> **Ce qui a été testé.** La voie A (nom de domaine, redirection de ports, Caddy) a été essayée pour de vrai par l'auteur, avec trois spectateurs dont deux en données mobiles. Les voies B (VPN) et C (relais sur un VPS) suivent les pratiques courantes mais n'ont **pas** été essayées par l'auteur. Les box, les fournisseurs et les pare-feu diffèrent beaucoup : attendez-vous à adapter.

## Quelle voie ?

| Votre situation | Voie |
|---|---|
| Tout le monde est sur votre réseau domestique | [Réseau local](#sur-votre-réseau-local) |
| Vos amis sont ailleurs, vous pouvez régler votre box, et vous avez une adresse IP publique | [A : nom de domaine et redirection de ports](#voie-a--nom-de-domaine-et-redirection-de-ports) |
| Vos amis sont ailleurs et vous préférez ne rien ouvrir sur internet (ou vous n'avez pas d'IP publique) | [B : un VPN](#voie-b--un-vpn) (les amis installent une application) |
| Vous n'avez pas d'IP publique (CGNAT) et vos amis ne doivent rien installer | [C : un relais sur un VPS](#voie-c--un-relais-sur-un-vps) |

**Ai-je une adresse IP publique ?** Comparez l'adresse « WAN » ou « Internet » affichée par votre box avec celle d'un site « quelle est mon IP ». Si elles diffèrent, ou si votre box affiche une adresse de `100.64` à `100.127`, votre fournisseur partage une adresse entre plusieurs clients (CGNAT) et vous ne pouvez pas utiliser la voie A. L'IPv6 permet parfois de contourner le problème quand tout le monde en a, mais ce n'est pas traité ici.

Quelle que soit la voie :

- Choisissez d'abord un **mot de passe hôte** solide (la console est derrière). Vos invités n'en ont jamais besoin, seul le lien de room leur sert.
- N'ouvrez jamais le port propre de Sofacrew (8080) sur internet. Il parle en HTTP clair. Seul un reverse proxy en HTTPS, ou un VPN, doit être joignable de l'extérieur.
- **Testez de l'extérieur avant la soirée** : ouvrez l'adresse sur un téléphone en données mobiles, pas sur le wifi de la maison.
- Dans la console, verrouillez la room quand tout le monde est entré (voir le README).

## Sur votre réseau local

Par défaut Sofacrew n'écoute que sur `127.0.0.1` (cette machine). Pour laisser entrer les autres appareils de votre réseau domestique, mettez `"host": "0.0.0.0"` dans `config/config.json` (ou `SOFACREW_HOST=0.0.0.0`) et ouvrez `http://<adresse de l'hôte>:8080` depuis l'autre appareil. C'est du HTTP clair : seulement sur un réseau de confiance. Avec Docker, le fichier compose publie le port sur `127.0.0.1` uniquement ; remplacez `127.0.0.1:` dans sa ligne `ports` par l'adresse de l'hôte sur le réseau local.

## Voie A : nom de domaine et redirection de ports

Il vous faut : un nom de domaine qui pointe sur votre IP publique, deux ports redirigés vers l'hôte, et un reverse proxy qui fournit le HTTPS (Caddy, avec des certificats Let's Encrypt automatiques).

1. **Donnez à l'hôte une adresse locale fixe.** Dans votre box, réservez une adresse pour la machine (une « réservation DHCP »). Piège : la réservation ne s'applique qu'au prochain renouvellement du bail de la machine. Renouvelez-le (sous Windows `ipconfig /release` puis `ipconfig /renew`, ou redémarrez) avant de créer la règle de redirection, sinon la règle vise l'ancienne adresse.
2. **Redirigez les ports TCP 80 et 443** de la box vers cette adresse. Le 443 porte la vidéo ; le 80 sert à obtenir le certificat et à rediriger vers le HTTPS. Ne redirigez pas le 8080.
3. **Obtenez un nom** qui pointe sur votre IP publique. Un nom DNS dynamique gratuit convient (DuckDNS, No-IP et d'autres). Si votre adresse change de temps en temps, le nom doit être mis à jour quand elle change : beaucoup de box savent le faire, sinon un petit client sur l'hôte.
4. **Démarrez Sofacrew avec Caddy.**
   - Avec Docker : mettez `SOFACREW_DOMAIN=votre.nom.exemple` dans `.env`, puis `docker compose --profile public up -d`. Caddy démarre à côté de Sofacrew et obtient seul le certificat.
   - Sans Docker : installez [Caddy](https://caddyserver.com/docs/install), puis lancez `SOFACREW_DOMAIN=votre.nom.exemple caddy run --config Caddyfile` dans le dossier de Sofacrew (sous Windows, définissez d'abord la variable avec `set SOFACREW_DOMAIN=votre.nom.exemple`). Le `Caddyfile` fourni envoie tout vers Sofacrew sur `localhost:8080`.
5. **Vérifiez** depuis un téléphone en données mobiles : `https://votre.nom.exemple` doit afficher la connexion à la console. La première requête peut prendre quelques secondes, le temps d'émettre le certificat.

Si ça ne marche pas :

- *Le navigateur n'aboutit pas* : un port n'est pas redirigé, un second routeur (double NAT) s'interpose, votre fournisseur bloque le 80 ou le 443 entrants (certains le font sur les offres grand public), ou vous êtes derrière un CGNAT.
- *Le certificat est refusé* : le nom ne pointe pas encore sur votre adresse publique, ou le port 80 n'arrive pas à Caddy. Regardez le journal de Caddy.
- *Ça marche depuis le téléphone mais pas depuis votre propre ordinateur* : certaines box ne rebouclent pas une requête vers leur propre adresse publique. Utilisez `http://localhost:8080` sur l'hôte lui-même.
- *Autre chose utilise déjà le port 80 ou 443 sur l'hôte* (un autre serveur web) : arrêtez-le, ou faites tourner Caddy sur une autre machine.

## Voie B : un VPN

Un VPN comme [Tailscale](https://tailscale.com), WireGuard ou ZeroTier met l'hôte et vos amis sur un même réseau privé. Rien n'est ouvert sur votre box, ça marche derrière un CGNAT, et le trafic est chiffré par le VPN. Le prix : **chaque ami installe l'application du VPN et rejoint votre réseau.**

1. Installez le VPN sur l'hôte et sur l'appareil de chaque ami, et rejoignez le même réseau (la documentation du VPN explique comment inviter des gens).
2. Faites écouter Sofacrew sur le VPN : `"host": "0.0.0.0"` (ou l'adresse VPN de l'hôte) dans `config/config.json`.
   - Avec Docker, changez la ligne `ports` de `compose.yaml` pour publier sur l'adresse VPN, par exemple `"100.64.0.10:8080:8080"` (mettez la vraie adresse VPN de l'hôte), et remplacez `SOFACREW_TRUST_PROXY: "loopback, uniquelocal"` par `"loopback"`. Le compteur de verrouillage du mot de passe hôte est alors partagé par tous ceux qui sont sur le VPN : quelqu'un qui tape 10 mots de passe faux bloque la console 10 minutes (les liens de room continuent de marcher).
3. Vos amis ouvrent `http://<adresse VPN de l'hôte>:8080/room/...` avec le lien de room que vous leur donnez (remplacez l'adresse dans le lien si la console affiche `localhost`).

Le HTTP clair dans le VPN convient puisque le VPN chiffre. Sur une adresse HTTP clair qui n'est pas `localhost`, les navigateurs désactivent quand même quelques fonctions, comme le bouton de copie de la console (la console affiche alors le texte pour que vous le copiiez à la main). Certains VPN peuvent fournir un nom HTTPS : voyez leur documentation.

## Voie C : un relais sur un VPS

Si vous n'avez pas d'adresse publique et que vos amis ne doivent rien installer, louez un petit serveur (un VPS) qui en a une. Il fait le HTTPS et relaie vers votre machine par un tunnel que votre machine ouvre.

1. **VPS** : n'importe quel petit serveur Linux convient. Faites pointer un nom de domaine sur son adresse. Installez-y Caddy avec un `Caddyfile` comme :
   ```
   votre.nom.exemple {
       reverse_proxy 127.0.0.1:8080
   }
   ```
2. **Tunnel de l'hôte vers le VPS** : le plus simple est un tunnel SSH inverse, ouvert depuis votre machine :
   ```
   ssh -N -R 127.0.0.1:8080:localhost:8080 utilisateur@votre-vps
   ```
   Le port 8080 du VPS (uniquement sur sa boucle locale) mène alors à Sofacrew chez vous. Gardez-le ouvert avec `autossh` ou un service qui le relance. WireGuard est une bonne alternative.
3. Sofacrew voit le VPS comme son proxy. Si le tunnel arrive sur la boucle locale de l'hôte (comme ci-dessus), le réglage par défaut `SOFACREW_TRUST_PROXY=loopback` convient.

Deux avertissements. Un relais règle l'*adresse*, pas la *bande passante* : la vidéo de chaque spectateur part toujours de votre débit montant vers le VPS, donc votre débit montant et le trafic inclus chez l'hébergeur comptent (comptez quelques mégabits par seconde par spectateur en 1080p, davantage pour une source à fort débit). Et certains services de « tunnel gratuit » interdisent la vidéo en continu dans leurs conditions : lisez-les avant de vous y fier.

## Donner le lien à vos amis

Dans la console, `Créer une room` copie une invitation prête à coller. Le lien porte le jeton de la room : quiconque l'a peut regarder les épisodes de cette room, et rien d'autre, donc ne l'envoyez qu'aux personnes voulues. Verrouillez la room quand tout le monde est entré, et fermez-la à la fin.
