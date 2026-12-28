# P6 : continuité sans Internet et mode hors ligne

## Constat

Aujourd'hui, le mode hors ligne n'existe pas : le portail signale la coupure et reprend seul au retour (P6-07, fait). La base et les serveurs sont hébergés hors de l'hôpital, donc une
coupure Internet arrête tout. Seul le pont des automates garde ses messages en attente (`services/lab-bridge/src/forward.ts`).

## Principe retenu

Deux pannes différentes demandent deux réponses.

| Panne                | Réponse                                                           | Tickets       |
| -------------------- | ----------------------------------------------------------------- | ------------- |
| Internet coupé       | Un **serveur dans l'hôpital** : tout continue sur le réseau local | P6-01 à P6-03 |
| Wi-Fi ou poste coupé | Lecture d'un cache chiffré et saisie en attente **limitée**       | P6-04 à P6-07 |
| Tout coupé           | Papier préparé à l'avance                                         | P6-08         |

La première ligne apporte l'essentiel du bénéfice. **Ne commencez pas P6-04 avant P6-01.**

### Ce qui reste interdit hors ligne

| Action                                         | Pourquoi                                             |
| ---------------------------------------------- | ---------------------------------------------------- |
| Encaisser, annuler, rembourser                 | caisse fausse, reçus en double                       |
| Attribuer un lit, une salle, une poche de sang | deux patients pour une ressource                     |
| Délivrer un médicament                         | stock et ordonnance déjà servie                      |
| Signer une ordonnance                          | alertes d'allergie incalculables sans données à jour |
| Valider un résultat de laboratoire             | valeur critique non transmise                        |

### Ce qui est permis hors ligne

Constantes et transmissions infirmières (P2-01), et brouillon de consultation. Ce sont des ajouts datés : ils ne prennent la ressource de personne.

## P6-01 : décision d'architecture

Écrivez `docs/adr/0007-continuite-et-hors-ligne.md` avec le modèle `docs/adr/0000-modele.md`. Contenu : le constat, le principe et les deux tableaux ci-dessus, les options
écartées (tout hors ligne avec fusion automatique ; deux bases qui écrivent toutes les deux), et la règle « une seule base écrit ». Mettez à jour l'ADR-0001, qui annonce ce sujet.
**Un humain valide avant la suite** (D-16).

## P6-02 : serveur local de l'hôpital

**Fichiers** : `infra/onprem/docker-compose.yml`, `infra/onprem/README.md`, `docs/runbooks/serveur-local.md`.

1. Partez de `infra/compose/docker-compose.dev.yml` et de `infra/nginx/nginx.prod.conf.template`. Différences : Keycloak en mode production avec sa propre base ; HTTPS
   obligatoire (la connexion et `crypto.randomUUID` l'exigent) ; seul Nginx publie un port ; `restart: unless-stopped` ; images figées par condensat ; limites de mémoire.
2. Nom interne, par exemple `chu.lan`, servi par le DNS local. **Le nom doit fonctionner sans Internet.** Certificat d'une autorité interne installée sur les postes.
3. Heure : serveur NTP local. Un décalage de plus de 5 minutes casse les jetons et l'heure des soins.
4. Vérifiez que le portail ne charge rien d'Internet : la règle `default-src 'none'` de Nginx le garantit ; contrôlez aussi les polices.
5. Matériel à demander au CHU : deux machines, onduleur, disques en miroir, commutateur et bornes sur onduleur.

**Acceptation, sur une machine de test** : câble Internet débranché et navigateur neuf, le parcours complet (`parcours-complet.mjs`) réussit. Après une coupure
électrique, tout redémarre seul en moins de 10 minutes.

## P6-03 : secours et copie hors site

Prérequis : P6-02, P8-02.

- Réplication continue de PostgreSQL vers la deuxième machine. La bascule est **manuelle**, avec une procédure écrite : une bascule automatique peut créer deux bases qui écrivent.
- Archivage continu des journaux, chiffré, copié hors site quand Internet est présent. La file d'attente a une taille maximale et une alerte.
- La base en ligne devient une **copie en lecture** pour le portail patient, ou le portail patient attend le retour d'Internet : à trancher en P6-01.
- Migration de la base actuelle vers le serveur local : procédure d'essai, comparaison avec `tools/backup/counts.sh`, fenêtre d'arrêt, retour arrière.

**Acceptation** : arrêt brutal de la première machine, reprise sur la seconde en suivant la procédure, sans perte d'un paiement confirmé.

## P6-04 : application installable

Prérequis : P0-04, P6-01. **Fichiers** : `apps/portal/public/manifest.webmanifest`, `apps/portal/public/sw.js`, `apps/portal/src/offline/register.ts`.

- Le service worker met en cache **seulement** l'écran de base et `/assets/*` (noms avec empreinte). **Jamais** `/api/`, `/auth/` ni `/patient`.
- `index.html` : réseau d'abord, cache si le réseau échoue. `/assets/` : cache d'abord.
- La liste des fichiers à mettre en cache est produite à la construction par un petit module Vite écrit dans `vite.config.ts`. Pas de nouvelle dépendance.
- Nouvelle version : bandeau « Une mise à jour est prête », appliquée au clic. **Jamais** de rechargement automatique : une saisie serait perdue.
- Nginx : ajoutez `worker-src 'self'; manifest-src 'self'` à la règle de sécurité dans `infra/nginx/nginx.prod.conf.template` et `deploy/fly/nginx.fly.conf.template` ;
  `sw.js` et `index.html` avec `Cache-Control: no-cache`.
- Retrait d'urgence : un `sw.js` qui se désinscrit et vide ses caches, documenté dans `docs/runbooks/`.

**Tests navigateur** (`offline.mjs`) : page chargée, `context.setOffline(true)`, rechargement, l'écran de base s'affiche ; aucune réponse de `/api/` dans `caches`.

## P6-05 : lecture hors ligne chiffrée

Prérequis : P6-04. **Fichier** : `apps/portal/src/offline/store.ts`. Décision D-16 sur la durée de conservation.

1. IndexedDB `chu`, tables `records` et `outbox`. Chaque valeur est chiffrée en AES-GCM (Web Crypto), avec un vecteur aléatoire de 12 octets par écriture.
2. Clé : générée par l'API à la connexion, propre à la personne et stable d'une session à l'autre (`GET /api/offline/key`), gardée **en mémoire seulement**. Conséquence assumée : navigateur fermé hors ligne,
   données illisibles jusqu'à la prochaine connexion. Les saisies en attente restent chiffrées et sont récupérées par la même personne.
3. Contenu : patients des séjours en cours du service choisi et dossiers ouverts pendant la garde. 200 au plus. Bandeau, allergies, constantes, transmissions, ordres actifs.
4. Expiration : 12 heures par défaut. Effacement de `records` à la déconnexion et au changement de personne.
5. Affichage : « Données du 24/12 à 14 h 05, hors ligne » en permanence. Une allergie absente du cache s'affiche « inconnue », **jamais** « aucune ».
6. La mise en cache passe par une route dédiée, tracée (`offline.cache`).

Le commentaire de `ui.tsx` interdit toute donnée de santé dans un stockage. Mettez-le à jour : l'exception est ce magasin chiffré, et lui seul.

**Tests** : contenu d'IndexedDB sans nom lisible ; effacement à la déconnexion ; autre personne sur le même poste, rien de visible ; expiration.

## P6-06 : saisies en attente

Prérequis : P6-05, P2-01. **Fichier** : `apps/portal/src/offline/outbox.ts`.

1. Une saisie en attente contient : clé d'idempotence, méthode, adresse, corps, personne, heure de saisie, état (`waiting`, `sending`, `refused`).
2. Liste fermée des adresses acceptées, dans une constante : relevés infirmiers et brouillon de consultation. Toute autre écriture hors ligne échoue tout de suite, avec un message clair.
3. `observedAt` est l'heure de la saisie, pas celle de l'envoi. Un écart d'horloge supérieur à 5 minutes avec le serveur est signalé.
4. Au retour du réseau, envoi **dans l'ordre**, un par un, seulement si la **même personne** est connectée.
5. Réponse 2xx ou `already_done` : supprimée. Refus 4xx : état `refused`, conservée, montrée à la personne qui corrige ou abandonne avec confirmation. Erreur 5xx : nouvel essai plus tard.
6. Brouillon de consultation : 409 `edit_conflict` ouvre l'écran de comparaison existant. Pas de fusion automatique.
7. Indicateur permanent : « 3 saisies en attente ». Déconnexion avec des saisies en attente : avertissement.
8. Conservation des clés côté serveur : 48 heures (`RETENTION_HOURS`). Une saisie de plus de 40 heures n'est plus envoyée seule : la personne vérifie d'abord le dossier.

**Tests** : coupure après l'envoi mais avant la réponse, un seul relevé en base ; dix saisies dans l'ordre ; refus visible ; autre personne connectée, rien n'est envoyé ;
encaissement hors ligne refusé.

## P6-07 : pertes de réseau courtes

- `useLive` : après un échec, espacez les essais (5, 10, 20, puis 30 secondes) et reprenez au retour du réseau.
- `OfflineBanner` se fie à `navigator.onLine`, qui reste vrai quand seul le serveur est coupé. Ajoutez un contrôle de `/health` après deux échecs, et distinguez
  « réseau coupé » de « serveur injoignable ». Nginx doit relayer `/health` sans exposer `/metrics`.

**Tests** : API arrêtée puis relancée, l'écran reprend sans rechargement et sans perdre une saisie.

**Réalisé** : `apps/portal/src/net.ts` (état du lien, contrôle de `/health`), `shell/NetBanner.tsx`, `useLive` et `untilLoaded`.

- Un appel resté sans réponse, puis un contrôle de `/health` raté : cela fait les deux échecs, en une à deux secondes. Un appel muet est
  repéré après 10 secondes. Une seule adresse en panne ne déclenche pas le bandeau.
- Au retour, seules les **lectures** sont refaites. Une action ne repart jamais toute seule ; refaite à la main, elle garde sa clé et n'est
  enregistrée qu'une fois.
- Toute lecture unique d'un écran passe par `untilLoaded`, rendue comme nettoyage du `useEffect`. Un écran qui n'a pas pu lire le dit : il
  n'affiche jamais « aucun patient » à la place.
- Il faut un serveur : ce lot ne permet **pas** de travailler hors ligne (P6-01 à P6-06).

## P6-08 : fiches papier de secours

- `GET /api/downtime/ward?department=`, droit `stay:read` : liste imprimable des hospitalisés (lit, allergies, ordres actifs, dernières constantes).
- Impression au début de chaque garde. Fiches vierges bilingues : admission, relevé, demande, reçu numéroté.
- Écran de **rattrapage** : saisie après coup avec l'heure réelle et la mention « saisi après une panne ».
- Mettez à jour `docs/bascule/plan-de-bascule.md`, partie panne, et faites un exercice par trimestre.

**Fait** (règles à confirmer : Q50, Q51 ; le premier exercice reste à faire par le CHU). Module `downtime`, migration `0076_downtime.sql`, écran « Panne et fiches papier », fiche 25. Différences avec le texte ci-dessus :

- **`POST /api/downtime/ward-prints`** (droit `stay:read`) au lieu de `GET /ward?department=` : chaque impression prend des numéros de fiche et laisse une ligne d'audit par patient. Le choix se fait par **unité** (celle des lits), pas par service.
- La fiche de l'unité donne aussi les prises des 24 heures suivantes, l'heure d'édition, la limite, et des lignes numérotées à remplir.
- **Une ligne de fiche se ressaisit une seule fois** (numéro de fiche et numéro de ligne, uniques en base). Une fiche sans numéro imprimé reçoit un numéro écrit à la main (`M-…`).
- **Soins** : le module concerné enregistre le soin à l'heure réelle, avec tous ses contrôles, dans la même transaction que l'origine papier. L'entrée au lit et la note du médecin ne permettaient pas de dire l'heure réelle : elles l'acceptent maintenant, **depuis la ressaisie seulement**.
- **Admission, demande, paiement** : la fiche est réservée, la saisie se fait dans l'écran habituel, puis la fiche est reliée au numéro obtenu. Leur heure dans le système reste celle de la saisie ; l'heure réelle est gardée avec la fiche.
- **Pas couvert** : la sortie d'un patient, les résultats d'analyses et la délivrance des médicaments n'ont pas d'heure réelle. Une sortie faite sur papier avant minuit et saisie le lendemain compte une nuit de trop (Q51).
- **Fiches vierges sans serveur** : `apps/portal/public/secours/*.html`, écrites par `node services/api/src/blank-forms-cli.ts` à partir du même code que les fiches numérotées ; un essai refuse des fichiers en retard.
- **Lien avec P6-04** : le lot hors ligne doit ajouter `/secours/*` aux fichiers gardés par l'application installée. Les routes de `downtime` ne passent pas par les saisies en attente de P6-06.
