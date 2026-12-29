-- P0-06 : « Mes patients récents » lit les consultations d'un praticien sur quelques jours.
create index if not exists consultations_practitioner_idx on clinical.consultations (practitioner_id, opened_at desc);
