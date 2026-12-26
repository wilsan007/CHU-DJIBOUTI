# Plan d'implémentation du SIH du CHU

Écrit le 24 décembre 2026 à partir du code du dépôt. Il couvre ce qui manque, ce qui est à corriger, à améliorer et à optimiser. Il est
fait pour être exécuté **ticket par ticket** par un agent codeur débutant, sous la relecture d'un humain.

## Comment s'en servir

1. Lisez [`00-regles.md`](00-regles.md) en entier : interdits, commandes, critères de fin, cas où il faut s'arrêter.
2. Gardez [`01-modeles.md`](01-modeles.md) ouvert : migration, service, route, événement, rôle, écran, test.
3. Prenez dans le tableau le premier ticket « à faire » dont les prérequis sont « fait » et qui n'est pas bloqué.
4. Suivez le déroulé de `00-regles.md`, section 2. Mettez le statut à jour ici.

Consigne à donner à l'agent pour chaque ticket :

> Lis `docs/plan/00-regles.md` et `docs/plan/01-modeles.md`, puis réalise uniquement le ticket P1-03. Arrête-toi si une condition de la
> section 6 des règles est remplie. À la fin, donne les commandes lancées et leur résultat réel.

## Ce qui est déjà prêt

Les tickets P0-00 à P0-05, P2-01, P4-02 à P4-04 et P9-01 à P9-09 sont **dans le code** : ne plus appliquer les fichiers de [`correctifs/`](correctifs/), gardés pour mémoire. Les vérifications réellement faites sont dans [`docs/verification.md`](../verification.md). Prochain numéro de migration libre pour un travail non prévu ici : **0053**. Les autres tickets sont des spécifications à coder. Les blocs SQL complets de ce plan ont été exécutés sans erreur sur une base jetable ; les tables décrites en texte ou en tableau ne l'ont pas été.

## Ordre et statut

Statuts : à faire, en cours, en relecture, fait, bloqué. « Taille » : S (un écran ou une route), M (un module simple), L (à découper en plusieurs demandes de fusion).

| Ticket                                     | Sujet                                                 | Prérequis    | Migration  | Taille | Statut                                                                            |
| ------------------------------------------ | ----------------------------------------------------- | ------------ | ---------- | ------ | --------------------------------------------------------------------------------- |
| [P0-00](02-P0-corrections.md)              | Enregistrer le travail en cours (humain)              |              |            | S      | fait                                                                              |
| P0-01                                      | Tous les services visibles par le médecin (correctif) | P0-00        |            | S      | fait                                                                              |
| P0-02                                      | Écran des prestations des services (correctif)        | P0-01        |            | S      | fait                                                                              |
| P0-03                                      | Hospitalisation en urgence vitale (correctif)         | P0-02        |            | S      | fait                                                                              |
| P0-04                                      | Écritures sans doublon (correctif)                    | P0-03        | 0024       | M      | fait                                                                              |
| P0-05                                      | Codes SMS et migrations protégés (correctif)          | P0-04        |            | S      | fait                                                                              |
| P0-06                                      | Dossier patient après la consultation                 | P0-01        |            | M      | à faire                                                                           |
| [P1-01](03-P1-ecrans.md)                   | Patient non identifié, âge estimé                     | P0-00        |            | S      | fait                                                                              |
| P1-03                                      | Agendas des praticiens                                | P0-00        |            | M      | fait                                                                              |
| P1-02                                      | Rendez-vous et liste d'attente                        | P1-03        |            | M      | fait                                                                              |
| P1-04                                      | File d'attente et écran d'appel                       | P0-01        |            | S      | fait                                                                              |
| P1-05                                      | Doublons, import, préférences                         | P0-00        |            | M      | à faire                                                                           |
| P1-06                                      | Compléments de la consultation                        | P0-06        | 0054       | M      | partiel : pièces jointes et compte rendu faits ; ordonnances et allergies à faire |
| P1-07                                      | Compléments des catalogues                            | P0-00        | 0026       | M      | à faire                                                                           |
| P1-08                                      | Laboratoire : qualité et automates                    | P0-00        |            | M      | à faire                                                                           |
| P1-09                                      | Caisse : devis, duplicata, rapports                   | P0-00        |            | M      | à faire                                                                           |
| P1-10                                      | Stocks : commandes, inventaire                        | P0-00        |            | M      | à faire                                                                           |
| [P2-01](04-P2-hospitalisation-urgences.md) | Dossier de soins, API (correctif)                     | P0-05        | 0025       | S      | fait                                                                              |
| P2-02                                      | Feuille de soins, écran                               | P2-01        |            | M      | à faire                                                                           |
| P2-03                                      | Prescription hospitalière                             | P2-01        | 0027       | L      | à faire                                                                           |
| P2-04                                      | Administration des médicaments                        | P2-03        | 0028       | L      | à faire                                                                           |
| P2-05                                      | Changement de lit, annulation                         | P0-03        | 0029       | M      | à faire                                                                           |
| P2-06                                      | Évolution et compte rendu de sortie                   | P2-03        | 0030       | L      | à faire                                                                           |
| P2-07                                      | Urgences : tri et suivi                               | P0-03, P1-01 | 0031       | L      | fait (mise en service : D-03)                                                     |
| P2-08                                      | Tarif de nuit par service                             | P2-05        |            | M      | bloqué (Q24)                                                                      |
| P2-09                                      | Seuils des constantes par âge                         | P1-07        | 0032       | M      | à faire (valeurs : Q12)                                                           |
| [P3-01](05-P3-facturation.md)              | Créances des organismes                               | P1-09        | 0033       | L      | à faire                                                                           |
| P3-02                                      | Dettes des sorties impayées                           | P0-03        |            | M      | à faire                                                                           |
| P3-03                                      | Prix des médicaments                                  |              |            | L      | bloqué (Q17)                                                                      |
| [P4-01](06-P4-plateau-specialise.md)       | Bloc opératoire et anesthésie                         | P0-02        | 0034       | L      | à faire (mise en service : D-06)                                                  |
| P4-02                                      | Maternité                                             | P0-02        | 0035       | L      | fait (mise en service : D-07)                                                     |
| P4-03                                      | Nouveau-né et enfant jusqu’à 5 ans                    | P4-02        | 0052       | M      | fait (courbes et âges : D-07)                                                     |
| P4-04                                      | Vaccination et réactions                              | P1-10        | 0036       | M      | fait (calendrier : D-08)                                                          |
| P4-05                                      | Banque du sang                                        | P2-04        | 0037       | L      | à faire (mise en service : D-09)                                                  |
| P4-06                                      | Réanimation                                           | P2-02, P2-04 | 0038       | M      | à faire (mise en service : D-10)                                                  |
| [P5-01](07-P5-services-support.md)         | Décès et morgue                                       | P2-06        | 0039       | M      | à faire (mise en service : D-11)                                                  |
| P5-02                                      | Événements indésirables, hygiène                      | P0-04        | 0040       | M      | à faire (mise en service : D-12)                                                  |
| P5-03                                      | Séances : dialyse, chimiothérapie                     | P4-01        | 0041       | L      | à faire (mise en service : D-13, D-14)                                            |
| P5-04                                      | Biomédical                                            | P0-00        | 0042       | M      | à faire                                                                           |
| P5-05                                      | Stérilisation                                         | P4-01        | 0043       | M      | à faire                                                                           |
| P5-06                                      | Repas                                                 | P2-05        | 0044       | S      | à faire (D-15)                                                                    |
| P5-07                                      | Ambulances                                            | P2-07        | 0045       | M      | à faire                                                                           |
| P5-08                                      | Soldes de congés                                      | P0-00        | 0046       | M      | bloqué (Q30, Q32)                                                                 |
| [P6-01](08-P6-hors-ligne.md)               | Décision d'architecture hors ligne                    | P0-04        |            | S      | à faire                                                                           |
| P6-02                                      | Serveur local de l'hôpital                            | P6-01, D-16  |            | L      | bloqué (D-16)                                                                     |
| P6-03                                      | Secours et copie hors site                            | P6-02, P8-02 |            | L      | bloqué (D-16)                                                                     |
| P6-04                                      | Application installable                               | P6-01, D-16  |            | M      | bloqué (D-16)                                                                     |
| P6-05                                      | Lecture hors ligne chiffrée                           | P6-04        |            | L      | bloqué (D-16)                                                                     |
| P6-06                                      | Saisies en attente                                    | P6-05, P2-01 |            | L      | bloqué (D-16)                                                                     |
| P6-07                                      | Pertes de réseau courtes                              | P0-04        |            | S      | à faire                                                                           |
| P6-08                                      | Fiches papier de secours                              | P2-03        |            | M      | à faire                                                                           |
| [P7-01](09-P7-P8-echanges-exploitation.md) | Envoi réel des SMS                                    | P0-05        |            | S      | bloqué (Q10)                                                                      |
| P7-02                                      | Lecture du journal d'audit                            | P0-00        |            | S      | à faire                                                                           |
| P7-03                                      | Export FHIR en lecture                                | P2-06        |            | L      | à faire                                                                           |
| P7-04                                      | Statistiques sanitaires, DHIS2                        | P2-06        |            | L      | bloqué (D-17)                                                                     |
| P8-01                                      | Supervision                                           | P0-00        |            | M      | à faire                                                                           |
| P8-02                                      | Sauvegardes complètes                                 | P0-00        |            | M      | à faire                                                                           |
| P8-03                                      | Performances mesurées                                 | P8-01        |            | M      | à faire                                                                           |
| P8-04                                      | Sécurité                                              | P0-05        |            | L      | à faire                                                                           |
| P8-05                                      | Tests navigateur en intégration continue              | P0-05        |            | M      | à faire                                                                           |
| P8-06                                      | Laboratoire : compléments                             | P1-08        | 0047, 0048 | L      | bloqué (Q21)                                                                      |
| P8-07                                      | Visionneuse d'imagerie                                |              |            | L      | bloqué (Q28)                                                                      |
| P8-08                                      | Nettoyage de la documentation                         | P0-05        |            | S      | à faire                                                                           |
| [P9-01](10-P9-specialites.md)              | Moteur de formulaires (base, API, compte rendu)       | P0-01, P0-02 | 0049       | M      | fait (correctif)                                                                  |
| P9-02                                      | Écrans : consultation, prestations, historique        | P9-01        |            | M      | fait (correctif)                                                                  |
| P9-03                                      | Formulaires de chaque service                         | P9-01        |            | L      | fait (à valider : D-21)                                                           |
| P9-04                                      | Chargement et onglet « Formulaires » du catalogue     | P9-01        |            | M      | fait                                                                              |
| P9-05                                      | Rendez-vous en ligne pour tous les services           | P0-01        |            | S      | fait (réglage au catalogue ; D-19)                                                |
| P9-06                                      | Compte rendu obligatoire avant la fin de l'acte       | P9-02        |            | S      | fait                                                                              |
| P9-07                                      | Modèles de consultation filtrés par service           | P9-02        | 0050       | S      | fait                                                                              |
| P9-08                                      | Statistiques par service                              | P9-03        |            | M      | fait                                                                              |
| P9-09                                      | Test navigateur et fiches utilisateur                 | P9-02, P9-04 |            | M      | fait (scénario + fiche 12)                                                        |

### Ordre conseillé

1. **P0** en entier.
2. **P8-01, P8-02 et P6-07** : sécuriser l'existant.
3. **P1-03, P1-02, P1-01, P1-07**, puis le reste de P1.
4. **P2**, avec **P6-01** en parallèle : la décision d'achat du serveur local est longue.
5. **P3**, puis P4 et P5 selon les priorités du CHU. P7 et le reste de P8 au fil de l'eau.
6. **P9** ([10-P9-specialites.md](10-P9-specialites.md)) : services spécialisés, après P0.

Les migrations peuvent être fusionnées dans un ordre différent de leurs numéros : l'outil applique toutes celles qui manquent. Deux tickets ne doivent
jamais prendre le même numéro.

## Décisions attendues d'un humain

Les questions `Q` sont dans [`docs/questions.md`](../questions.md). Les suivantes sont propres à ce plan. L'agent ne les tranche pas.

| N°   | Décision                                                           | Qui                           | Bloque                            |
| ---- | ------------------------------------------------------------------ | ----------------------------- | --------------------------------- |
| D-01 | Relire et enregistrer le travail en cours sur la branche actuelle  | Chef de projet                | tout                              |
| D-02 | Nommer la personne qui relit et fusionne les tickets               | Chef de projet                | tout                              |
| D-03 | Échelle de tri des urgences et délais                              | Direction médicale            | mise en service de P2-07          |
| D-04 | Délai qui signale une prise de médicament en retard                | Médecins et pharmacie         | le signalement de P2-04           |
| D-05 | Organismes payeurs, format des bordereaux, délais                  | Direction financière          | mise en service de P3-01          |
| D-06 | Liste de contrôle du bloc, fiches d'anesthésie, salles             | Chirurgie et anesthésie       | mise en service de P4-01          |
| D-07 | Fiches de maternité, courbes de référence, certificat de naissance | Maternité et pédiatrie        | mise en service de P4-02 et P4-03 |
| D-08 | Calendrier vaccinal national                                       | Ministère de la Santé         | calcul des doses dues             |
| D-09 | Règles de transfusion, durée de validité des épreuves              | Responsable de la transfusion | mise en service de P4-05          |
| D-10 | Surveillance et scores de réanimation                              | Réanimation                   | mise en service de P4-06          |
| D-11 | Certificat de décès, règles de remise du corps                     | Direction et autorités        | mise en service de P5-01          |
| D-12 | Circuit de déclaration et d'analyse des incidents                  | Direction qualité             | mise en service de P5-02          |
| D-13 | Organisation de la dialyse                                         | Néphrologie                   | mise en service de P5-03          |
| D-14 | Projet séparé pour la prescription de chimiothérapie               | Cancérologie et pharmacie     | toute dose                        |
| D-15 | Informations visibles par la cuisine                               | Direction des soins           | P5-06                             |
| D-16 | Achat du serveur local, durée du cache, rôle de la base en ligne   | Direction et DSI              | P6-02 à P6-06                     |
| D-17 | Indicateurs et accès DHIS2                                         | Ministère de la Santé         | P7-04                             |
| D-18 | Accès aux dossiers : ouvert et tracé, ou restreint                 | Direction médicale            | une partie de P8-04               |
| D-19 | Services qui acceptent les rendez-vous en ligne (P9-05)            | Direction médicale            | ouverture d'autres services       |
| D-20 | Qui peut lire les examens de psychiatrie (P9)                      | Direction médicale            | accès au formulaire PSY           |
| D-21 | Médecin référent qui valide les formulaires de chaque service (P9) | Chefs de service              | validation des 44 formulaires     |
| D-22 | Faut-il ouvrir d'autres services spécialisés (P9)                  | Direction médicale            | nouveaux formulaires              |

## Avant toute utilisation avec de vrais patients

Terminer les tickets de ce plan ne suffit pas. Il faut aussi : les valeurs médicales validées et signées, un audit de sécurité extérieur, un exercice de restauration réussi, la
formation des agents et la période de double saisie de [`docs/bascule/plan-de-bascule.md`](../bascule/plan-de-bascule.md).
