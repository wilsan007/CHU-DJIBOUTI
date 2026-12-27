-- Où se trouve chaque lit : l'unité (`ward`, déjà présente) est le service ou le domaine ; s'y ajoutent l'étage et la chambre.
-- Facultatifs : un lit déjà enregistré garde un étage et une chambre « non précisés » jusqu'à ce que l'administrateur les saisisse.
-- 0 = rez-de-chaussée, nombre négatif = sous-sol.
alter table hosp.beds
  add column floor smallint check (floor between -5 and 50),
  add column room text check (room = btrim(room) and length(room) between 1 and 30);
