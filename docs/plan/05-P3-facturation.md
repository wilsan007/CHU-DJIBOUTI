# P3 : assurances, dettes et prix des médicaments

Argent : entiers en francs Djibouti, jamais de nombre à virgule. Tout mouvement est en ajout seul. Une erreur se corrige par une écriture inverse.

## P3-01 : créances des assurances et organismes

**Fait** (mise en service : D-05). Code dans `billing/claims.ts`, `claims-routes.ts`, `claims-schemas.ts` et `Claims.tsx`. La migration porte le numéro
**0063** ; elle fait foi, le SQL ci-dessous est la première esquisse. En plus du ticket : ligne retirée (`DELETE /claims/:id`) et brouillon annulé
(`/cancel`), acceptation groupée (`/accept-pending`), bordereau imprimable (`/print`), date d'envoi saisie, écriture inverse d'un versement
(`POST /payer-payments/:id/reverse`), somme rendue à l'organisme (montant négatif, limité au trop-perçu). Un bordereau n'est réglé que si
chaque ligne a sa décision. Une ligne refusée se corrige sur place ; elle n'est pas réclamée une seconde fois.

**Pourquoi.** `billing.invoices.payer_amount` calcule la part de l'organisme, mais rien ne permet de la réclamer ni de savoir si elle est payée.
**Migration** : `0033_claims.sql`, dans le schéma `billing`.

```sql
create table billing.claim_batches (
  id uuid primary key default gen_random_uuid(),
  number text not null unique,
  payer_code text not null,
  period_from date not null,
  period_to date not null,
  status text not null default 'draft' check (status in ('draft', 'sent', 'settled')),
  total integer not null default 0,
  created_by text not null,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  check (period_to >= period_from)
);
create table billing.claims (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null references billing.claim_batches (id),
  -- Une facture n'est réclamée qu'une fois.
  invoice_id uuid not null unique references billing.invoices (id),
  amount integer not null check (amount > 0),
  status text not null default 'pending' check (status in ('pending', 'accepted', 'partial', 'rejected')),
  accepted_amount integer check (accepted_amount between 0 and amount),
  reject_reason text
);
create table billing.payer_payments (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null references billing.claim_batches (id),
  amount integer not null check (amount <> 0),
  reference text not null,
  received_on date not null,
  recorded_by text not null,
  recorded_at timestamptz not null default now(),
  unique (batch_id, reference)
);
```

**Droit nouveau** : `billing:claims`, donné à `cashier` et `direction`. Mettez à jour la matrice de `auth.test.ts` : la direction ne voit que des
montants et des numéros de facture, **sans nom de patient** (elle n'a pas `patient:read`).

| Route                                                  | Effet                                                                                                     |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| `GET /api/billing/claims/pending?payerCode=&from=&to=` | factures payées par le patient, `payer_amount > 0`, non annulées, non réclamées                           |
| `POST /api/billing/claim-batches`                      | crée le bordereau et ses lignes dans une transaction ; numéro `B-000001`                                  |
| `POST /api/billing/claim-batches/:id/send`             | `draft` vers `sent` ; figé ensuite                                                                        |
| `POST /api/billing/claims/:id/decision`                | `{ status, acceptedAmount?, reason? }`                                                                    |
| `POST /api/billing/claim-batches/:id/payments`         | `{ amount, reference, receivedOn }`                                                                       |
| `GET /api/billing/claim-batches/:id/export`            | CSV avec `toCsv`                                                                                          |
| `GET /api/billing/receivables`                         | par organisme : réclamé, accepté, reçu, reste dû, ancienneté (0 à 30, 31 à 60, 61 à 90, plus de 90 jours) |

Cas particuliers :

- Facture `GRATUIT` : `payer_amount` est égal au total. Elle est validée en « exempt » par la caisse, donc réclamable au ministère.
- Avoir émis après réclamation : bordereau `draft`, la ligne est retirée ; bordereau envoyé, la ligne est marquée à régulariser.
- `status = settled` quand la somme reçue couvre la somme acceptée.

**Écran** : `Claims.tsx`, identifiant `claims`. **Tests** : facture réclamée une seule fois, même avec deux créations simultanées ; total du bordereau égal à la
somme des lignes ; paiement partiel ; rejet ; avoir ; ancienneté calculée au jour local ; direction sans nom de patient.

**Question à poser au CHU** (D-05) : format du bordereau, liste des organismes, délais de paiement.

## P3-02 : dettes des sorties impayées

**Fait** (relance : Q25). Code dans `billing/debts.ts`, `debts-routes.ts`, l'onglet « Dettes » de `Cashier.tsx` et `DirectionDebts.tsx`. En plus du ticket :
`GET /api/stays/held` et la carte « Sorties à autoriser » (la direction n'avait aucun écran pour exercer `stay:exit-unpaid`), export
(`?format=csv`), relevé du patient (`/patients/:id/debts/print`), ancienneté. L'accueil lit `GET /api/billing/patients/:id/debt` (oui ou non). La
justification médicale d'une urgence n'est jamais donnée à la caisse. Aucune migration.

**Pourquoi.** La direction peut autoriser une sortie impayée (`exit_unpaid_reason`), puis plus personne ne suit la dette. Prérequis : P0-03.

- Pas de nouvelle table : une dette est une facture `pending` d'un séjour `discharged`, ou d'une demande urgente libérée.
- `GET /api/billing/debts?q=&limit=`, droit `billing:pay` : patient, facture, montant, date, motif, ancienneté. La liste des séjours concernés vient
  d'une fonction exportée par `hospitalization/service.ts`.
- `GET /api/billing/debts/summary`, droit `dashboard:read` : nombre et total, sans nom.
- À l'accueil, un patient qui a une dette affiche « Facture en attente à la caisse », **sans montant** et **sans bloquer l'admission**.
- L'encaissement utilise la route `pay` existante.

**Tests** : une sortie impayée apparaît, puis disparaît après paiement ; l'admission reste possible ; la direction ne voit aucun nom.
Le paiement échelonné dépend de **Q8** : hors périmètre.

## P3-03 : prix et paiement des médicaments

**BLOQUÉ par Q17** : les médicaments se paient-ils avant délivrance ? Ne codez pas avant la réponse. Deux conceptions sont possibles :

| Réponse                | Conception                                                                                                                                                                                                                                                                        |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Gratuits ou inclus     | Rien à facturer. Ajoutez seulement le coût d'achat par lot pour les statistiques.                                                                                                                                                                                                 |
| Payés avant délivrance | `catalog.drug_prices (drug_code, price, valid_from, responsible)`. À la signature de l'ordonnance, un devis. À la pharmacie, le pharmacien choisit ce qui est disponible, la caisse encaisse, puis la délivrance est débloquée. Ajoutez un lien `prescription_id` sur la facture. |

Dans le second cas, facturez **ce qui sera délivré**, pas ce qui est prescrit, pour éviter un avoir à chaque rupture de stock.
