-- Ajout et modification de services par l'administrateur (écran « Catalogues »).
-- Les sept services d'origine (migration 0004) restent ; un service ajouté reçoit aussi un dépôt de consommation (stock).
grant insert, update on catalog.departments to chu_app;
