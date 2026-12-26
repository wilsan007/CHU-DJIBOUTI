-- P1-06 : une ordonnance annulée et une allergie retirée gardent leur motif et leur auteur.
alter table prescriptions.prescriptions
  add column cancel_reason text,
  add column cancelled_by text,
  add column cancelled_by_name text,
  add column cancelled_at timestamptz;
alter table clinical.allergies
  add column void_reason text;
