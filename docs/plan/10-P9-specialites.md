# P9 · Services spécialisés (yeux, nerfs, ventre, dents…)

> **État : code écrit pour P9-01 à P9-09 ; 282 tests sur 282.** Les champs de chaque service (P9-03) sont une proposition à
> valider par un médecin référent (D-21). Les écrans sont vérifiés par le scénario `apps/portal/e2e/specialites.mjs` (P9-09).

Lire d'abord [00-regles.md](00-regles.md) et [01-modeles.md](01-modeles.md). Un ticket = une branche.

## Le principe

Les services existent déjà au catalogue d'exemple (OPH, NEURO, GASTRO, DENT, ORL, CARDIO…), avec leur file d'attente, leur caisse
et leurs actes. Il leur manque **leur examen propre**. On ne crée pas un module par spécialité : un seul moteur affiche des
formulaires décrits en JSON. Ajouter un service = ajouter un formulaire, sans code.

Parcours commun : accueil → caisse → file du service → consultation + **examen spécialisé** → demande d'acte → caisse → ticket
du service → **compte rendu de l'acte** → relecture par le médecin → clôture.

## Ordre et état

| Ticket | Sujet                                             | Prérequis    | Migration | Taille | État                                           |
| ------ | ------------------------------------------------- | ------------ | --------- | ------ | ---------------------------------------------- |
| P9-01  | Moteur de formulaires (base, API, compte rendu)   | P0-01, P0-02 | 0049      | M      | Fait (correctif appliqué, tests verts)         |
| P9-02  | Écrans : consultation, prestations, historique    | P9-01        | —         | M      | Fait (correctif appliqué ; navigateur : P9-09) |
| P9-03  | Formulaires de chaque service                     | P9-01        | —         | L      | Fait (44 fichiers, à valider — D-21)           |
| P9-04  | Chargement et onglet « Formulaires » du catalogue | P9-01        | —         | M      | Fait                                           |
| P9-05  | Rendez-vous en ligne pour tous les services       | P0-01        | —         | S      | Fait, réglage au catalogue ; D-19              |
| P9-06  | Compte rendu obligatoire avant la fin de l'acte   | P9-02        | —         | S      | Fait                                           |
| P9-07  | Modèles de consultation filtrés par service       | P9-02        | 0050      | S      | Fait                                           |
| P9-08  | Statistiques par service                          | P9-03        | —         | M      | Fait                                           |
| P9-09  | Test navigateur et fiches utilisateur             | P9-02, P9-04 | —         | M      | Écrit (scénario + fiche 12)                    |

## P9-01 et P9-02 · appliquer les correctifs

Appliquer d'abord les correctifs P0-01 à P0-05 puis P2-01 : c'est dans cet ordre que les tests ont été passés.

```bash
git apply --check docs/plan/correctifs/P9-01.patch
```

```bash
git apply --index docs/plan/correctifs/P9-01.patch
```

Même chose avec `P9-02.patch`, sur sa propre branche. Si `--check` échoue : s'arrêter et demander, ne pas forcer.

**P9-01** crée `clinical.specialty_forms` (versions figées) et `clinical.specialty_records` (ajout seul : une correction est une
nouvelle révision). Code : `services/api/src/modules/clinical/{form-definition,forms,form-routes}.ts`.

| Route                                                    | Droit                               |
| -------------------------------------------------------- | ----------------------------------- |
| `GET /api/clinical/forms`                                | `clinical:read` ou `catalog:manage` |
| `PUT /api/clinical/forms`, `PATCH …/forms/:code`         | `catalog:manage`                    |
| `GET /api/consultations/:id/forms`                       | `clinical:read`                     |
| `POST /api/consultations/:id/forms/:code`                | `clinical:write`                    |
| `GET` et `POST` sous `/api/department-tickets/:id/forms` | les mêmes, et servir ce service     |
| `GET /api/patients/:id/specialty-records`                | `clinical:read`                     |
| `GET /api/specialty-records/:id/print`                   | `clinical:read`                     |

**P9-02** ajoute `apps/portal/src/SpecialtyForms.tsx`, utilisé par `Consultation.tsx`, `Tickets.tsx` et `Doctor.tsx`. La clôture est
bloquée tant qu'un examen n'est pas enregistré.

**Fini quand** : `pnpm run check` passe, et un essai à l'écran en français, en arabe et sur téléphone est fait (il ne l'a pas été).

## P9-03 · Formulaires de chaque service

Un fichier par formulaire dans `services/api/data/specialty-forms/`, par exemple :

```json
{
  "code": "OPH-EXAM",
  "fr": "Examen des yeux",
  "ar": "فحص العيون",
  "departments": ["OPH"],
  "sections": [
    {
      "fr": "Mesures",
      "ar": "القياسات",
      "fields": [
        {
          "code": "pressure",
          "type": "number",
          "fr": "Pression",
          "ar": "الضغط",
          "unit": "mmHg",
          "sides": true
        }
      ]
    }
  ]
}
```

- Types : `number`, `text`, `choice`, `multi`, `bool`, `date`, `teeth`. `sides: true` = droite et gauche.
- `options` est obligatoire pour `choice`, `multi` et `teeth` ; interdit ailleurs. `unit`, `min`, `max` : `number` seulement.
- `min` et `max` sont des bornes de définition (0 à 100 pour un pourcentage), **jamais un seuil médical inventé**.
- `departments` = examen de consultation ; `acts` = compte rendu d'un acte. Le service et l'acte doivent exister au catalogue.
- Une fiche reste « non validée » jusqu'à ce qu'un médecin référent la valide (`PATCH`, nom et date).

Contenu à proposer au médecin référent (liste de départ, à valider) :

| Service     | Examen de consultation                                     | Actes avec compte rendu             |
| ----------- | ---------------------------------------------------------- | ----------------------------------- |
| OPH         | acuité, réfraction, pression, cristallin, fond d'œil (D/G) | OPH-FO, OPH-TONO, OPH-REFRAC        |
| NEURO       | conscience, nerfs crâniens, force et réflexes (D/G)        | NEURO-EEG                           |
| GASTRO      | signes digestifs, palpation, foie, rate                    | GASTRO-FOGD, GASTRO-COLO            |
| DENT        | schéma dentaire (`teeth`), gencives, hygiène               | DENT-EXTR, DENT-SOIN, DENT-DETART   |
| ORL         | oreilles (D/G), nez, gorge                                 | ORL-AUDIO, ORL-LAV                  |
| CARDIO      | douleur, essoufflement, auscultation, œdèmes               | CARDIO-ECG, -EFFORT, -HOLTER, -MAPA |
| DERM        | type, siège et étendue des lésions                         | DERM-CRYO, DERM-BIOP                |
| GYN         | antécédents obstétricaux, examen                           | GYN-FROTTIS, GYN-COLPO              |
| URO         | signes urinaires, examen                                   | URO-SONDE                           |
| NEPH        | diurèse, œdèmes, dialyse en cours                          | NEPH-DIAL (voir P5-03)              |
| ENDO        | diabète, thyroïde, examen des pieds (D/G)                  | —                                   |
| ORTHO       | articulation, mobilité, douleur (D/G)                      | ORTHO-REDUC                         |
| REEDU       | bilan fonctionnel, objectifs                               | REEDU-SEANCE                        |
| PSY         | entretien, humeur, suivi (accès : décision D-20)           | PSY-SUIVI                           |
| NUTR, PED   | alimentation, croissance (voir P4-03)                      | NUTR-MAS, PED-CROIS                 |
| CHIR, ANEST | bilan avant opération (voir P4-01)                         | actes du bloc : P4-01               |

Test : lire chaque fichier, le passer dans `FormDefinitionSchema.parse`, et vérifier que les codes sont uniques.

**Fait** : 44 fichiers dans `services/api/data/specialty-forms/` (18 examens de service, 26 comptes rendus d'actes), testés
par `services/api/test/specialty-form-files.test.ts` (schéma, unicité, services et actes présents dans le catalogue d'exemple).
CHIR et ANEST ont leur examen de consultation ; le dossier du bloc opératoire reste dans P4-01 (D-06). Un test refuse tout maximum
qui ne vient pas de la définition d'une échelle (pourcentage, Glasgow, douleur, force). Tous restent **non validés** tant qu'un médecin référent ne les a pas validés (D-21).

## P9-04 · Chargement et onglet du catalogue

1. Dans `tools/dev-stack/demo-data.mjs`, après les actes, envoyer chaque fichier par `PUT /api/clinical/forms`. Relancer ne crée pas
   de version si rien n'a changé.
2. Dans `Catalog.tsx`, onglet `forms` : liste, version, état, « Valider » (nom, date) et « Retirer ». Pas d'éditeur de champs.
3. Test : deux chargements de suite laissent la version à 1.

**Fait** : `demo-data.mjs` envoie les 44 fichiers après les actes. Onglet « Formulaires » dans `Catalog.tsx` (liste, version,
état, validation avec nom et date, retrait, réactivation). Test : `specialty-form-files.test.ts` (deux `PUT` successifs :
`version: 1, created: false`).

## P9-05 · Rendez-vous en ligne

`bookable` (`services/api/src/modules/portal/service.ts`) appelle `listPractitioners(db, "CONS")` : seuls les médecins de la
consultation générale apparaissent. Renvoyer les praticiens actifs des services ouverts en ligne, avec le code et les noms du
service, puis ajouter le choix du service avant celui du médecin dans `PatientApp.tsx`. **Attendre D-19.** Contrôler aussi le service
dans `bookMine`, sinon un patient peut réserver ailleurs en connaissant l'identifiant. Adapter `portal.test.ts`.

**Fait** : réglage par service (`catalog.departments.online_booking`, migration 0051, `CONS` seul ouvert au départ) ; `bookable`
renvoie le service et ses deux libellés ; `bookMine` refuse un praticien hors de ces services (`not_bookable`, 400) ;
`PatientApp.tsx` choisit le service avant le médecin ; `portal.test.ts` adapté (praticien d'un autre service ni proposé ni
réservable). Ouvrir un autre service = cocher « Rendez-vous en ligne » dans Catalogues → Services.

## P9-06 · Compte rendu obligatoire

Dans `completeTicket` (`orders/service.ts`), refuser (`result_missing`, 409) si un acte du ticket a un formulaire actif sans réponse.
Les modules ne lisent pas les tables des autres : passer par une fonction de `clinical/forms.ts`. Celui-ci importe déjà
`orders/service.ts` : faire le contrôle dans la route pour éviter un import circulaire. À l'écran, bloquer aussi « Terminer »
quand la saisie n'est pas enregistrée (`onUnsaved`) : **aujourd'hui P9-02 ne le fait pas**.

**Fait** : `assertTicketReportsPresent` dans `clinical/forms.ts`, appelée par la route
`POST /api/department-tickets/:id/complete` (`result_missing`, 409) ; `Tickets.tsx` transmet `onUnsaved` et bloque « Terminer »
avec `why.formUnsaved`. Test dans `specialty-forms.test.ts` et scénario navigateur.

## P9-07 à P9-09

- **P9-07** : ajouter un service facultatif aux modèles, et ne proposer que ceux du service et les modèles communs.
  **Fait** : migration `0050_template_department.sql` (`department_code` facultatif, index) ; `listTemplates` filtre par
  service (`departmentCode is null or department_code = $service`) ; `startConsultation` refuse un modèle d'un autre service
  (`wrong_department`, 400) ; `Consultation.tsx` envoie `?department=`. Test dans `clinical.test.ts`.
- **P9-08** : par service et par période : consultations, actes terminés, délai entre paiement et réalisation. Aucun nom de patient.
  **Fait** : `GET /api/dashboard/departments?from&to` (`dashboard:read`, 366 jours au plus) ; bloc « Statistiques par service »
  dans `Direction.tsx` ; test `specialty-stats.test.ts` (recalcul indépendant, aucune donnée de patient, période invalide refusée).
- **P9-09** : scénario `apps/portal/e2e/specialites.mjs` (examen des yeux, schéma dentaire, acte avec compte rendu, arabe,
  téléphone), ajouté à `run-all.sh` ; fiche dans `docs/user-guides/`.
  **Fait** : scénario ajouté à `run-all.sh` et fiche `docs/user-guides/12-examens-specialises.md`.

## Décisions à prendre par le CHU

- **D-19** : quels services acceptent les rendez-vous en ligne ? L'administrateur les coche dans Catalogues → Services
  (aujourd'hui `CONS` seulement).
- **D-20** : qui peut lire les examens de psychiatrie ? Aujourd'hui, tout rôle ayant `clinical:read` (le formulaire `PSY-EXAM`
  existe comme les autres).
- **D-21** : quel médecin référent valide les formulaires de chaque service ? Aucun n'est validé à la livraison ; l'onglet
  « Formulaires » du catalogue sert à cela (nom du médecin saisi à la main, puis confirmation).
- **D-22** : faut-il ouvrir d'autres services (pneumologie, infectiologie, médecine interne, rhumatologie, hématologie, oncologie,
  neurochirurgie, chirurgie pédiatrique, néonatologie, anatomopathologie, médecine légale) ? Ajouter un service = un fichier JSON
  dans `services/api/data/specialty-forms/`.

## Reste ouvert

- Réponse à D-19 (services en ligne, à cocher dans le catalogue) et validation médicale des 44 formulaires (D-21).
- Bloc opératoire (protocole opératoire, surveillance d'anesthésie) : P4-01 (D-06). Vaccination : P4-04.
- Scénario navigateur `specialites` : à rejouer sur la pile complète avant mise en service (voir `apps/portal/README.md`).
