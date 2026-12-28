-- P7-02 : lire le journal d'audit par personne. Sans cet index, chercher les actions d'un agent relit toute la période.
create index audit_log_actor_idx on audit.log (actor_id, at);
