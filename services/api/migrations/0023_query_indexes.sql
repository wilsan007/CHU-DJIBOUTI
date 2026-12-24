-- Index des recherches réellement faites par l'application et qui lisaient toute la table (constaté avec EXPLAIN sur un
-- volume de plusieurs années). Aucune donnée ni règle n'est modifiée : le code fonctionne avec ou sans cette migration.

-- Dossiers fusionnés : cette recherche est faite à presque chaque lecture d'un dossier (patient et dossiers absorbés).
create index if not exists patients_merged_into_idx on identity.patients (merged_into) where merged_into is not null;

-- Facturation : facture d'une admission ou d'une demande, espèces attendues à la clôture d'une caisse, avoirs du jour.
create index if not exists invoices_encounter_idx on billing.invoices (encounter_id);
create index if not exists invoices_order_number_idx on billing.invoices (order_number) where order_number is not null;
create index if not exists invoices_credit_note_day_idx on billing.invoices (issued_at) where kind = 'credit_note';
create index if not exists payments_cash_session_idx on billing.payments (cash_session_id);

-- Tableau de bord : activité d'un jour ou d'une période.
create index if not exists encounters_opened_idx on billing.encounters (opened_at);
create index if not exists consultations_closed_idx on clinical.consultations (closed_at) where closed_at is not null;
create index if not exists service_orders_placed_idx on orders.service_orders (placed_at);
create index if not exists service_orders_released_idx on orders.service_orders (released_at) where released_at is not null;
create index if not exists lab_requests_created_idx on lab.requests (created_at);
create index if not exists dispensations_created_idx on pharmacy.dispensations (created_at);

-- Dossier clinique : consultations d'une admission, pièces d'une consultation.
create index if not exists consultations_encounter_idx on clinical.consultations (encounter_id);
create index if not exists documents_consultation_idx on clinical.documents (consultation_id);

-- Services : derniers tickets d'un service, échantillons à traiter et leurs analyses, rendez-vous d'un jour.
create index if not exists tickets_department_released_idx on orders.department_tickets (department_code, released_at);
create index if not exists specimens_collected_idx on lab.specimens (collected_at);
create index if not exists request_tests_specimen_idx on lab.request_tests (specimen_id) where specimen_id is not null;
create index if not exists appointments_starts_idx on appointments.appointments (starts_at);

-- Séjours : demandes et soins d'un séjour.
create index if not exists stay_orders_stay_idx on hosp.stay_orders (stay_id);
create index if not exists charges_stay_idx on hosp.charges (stay_id);
