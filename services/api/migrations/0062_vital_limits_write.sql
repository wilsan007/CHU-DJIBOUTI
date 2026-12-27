-- Seuils des constantes modifiables par l'administration (P1-07), avec la date de validation.
-- Les mesures existantes ne se créent ni ne se suppriment : seule la mise à jour est accordée.
alter table catalog.vital_limits add column validated_on date;
grant update on catalog.vital_limits to chu_app;
