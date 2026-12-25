-- Clés d'idempotence : une écriture renvoyée après une coupure de réseau n'est jamais exécutée deux fois.
-- La clé est insérée DANS la transaction métier : soit les deux sont enregistrées, soit aucune.
create schema requests;

create table requests.idempotency_keys (
  user_id text not null,
  key uuid not null,
  -- Empreinte de la méthode, de l'adresse et du contenu : une même clé ne sert qu'à une seule action.
  fingerprint text not null,
  -- Nuls tant que la réponse n'a pas été conservée (arrêt du serveur juste après l'enregistrement).
  status integer,
  response text,
  created_at timestamptz not null default now(),
  primary key (user_id, key)
);
create index idempotency_keys_created_idx on requests.idempotency_keys (created_at);

revoke all on schema requests from public;
revoke all on all tables in schema requests from public;
grant usage on schema requests to chu_app;
-- Suppression autorisée : les réponses contiennent des données de santé et sont purgées après 48 heures.
grant select, insert, update, delete on requests.idempotency_keys to chu_app;
