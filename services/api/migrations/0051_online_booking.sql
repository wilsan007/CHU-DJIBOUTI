-- Rendez-vous en ligne par service : un réglage de l'administrateur (décision D-19), plus une liste écrite dans le code.
-- La consultation externe reste seule ouverte, comme avant.
alter table catalog.departments add column online_booking boolean not null default false;
update catalog.departments set online_booking = true where code = 'CONS';
