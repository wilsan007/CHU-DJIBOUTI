-- P1-06 : titre et auteur d'une pièce jointe, et retrait motivé (fichier du mauvais patient, photo illisible).
-- Une pièce jointe reste en ajout seul : le retrait est une ligne à part, elle aussi définitive.
alter table clinical.attachments
  add column title text,
  add column uploaded_by_name text;

create table clinical.attachment_voids (
  attachment_id uuid primary key references clinical.attachments (id),
  reason text not null check (length(btrim(reason)) >= 5),
  voided_by text not null,
  voided_by_name text,
  voided_at timestamptz not null default now()
);
create trigger attachment_voids_no_change before update or delete on clinical.attachment_voids
  for each row execute function clinical.refuse_change();
create index attachments_consultation_idx on clinical.attachments (consultation_id);

grant select, insert on clinical.attachment_voids to chu_app;
