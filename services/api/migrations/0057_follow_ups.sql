-- « Patient à revoir » : le médecin demande, la réception planifie, le médecin voit où en est sa demande.
create table appointments.follow_ups (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null,
  department_code text not null,
  -- Praticien souhaité ; vide : n'importe lequel du service.
  practitioner_id text references appointments.practitioners (id),
  earliest date not null,
  latest date not null,
  -- Consigne pour la réception, sans information médicale.
  note text check (length(note) <= 300),
  status text not null default 'open' check (status in ('open', 'booked', 'cancelled')),
  requested_by text not null,
  requested_by_name text,
  requested_at timestamptz not null default now(),
  appointment_id uuid references appointments.appointments (id),
  closed_by_name text,
  closed_at timestamptz,
  close_reason text,
  check (latest >= earliest),
  check ((status = 'booked') = (appointment_id is not null)),
  check ((status = 'cancelled') = (close_reason is not null))
);
create index follow_ups_open_idx on appointments.follow_ups (latest) where status = 'open';
create index follow_ups_patient_idx on appointments.follow_ups (patient_id);
create index follow_ups_requester_idx on appointments.follow_ups (requested_by, requested_at);
create index follow_ups_appointment_idx on appointments.follow_ups (appointment_id) where appointment_id is not null;

revoke all on appointments.follow_ups from public;
grant select, insert, update on appointments.follow_ups to chu_app;
