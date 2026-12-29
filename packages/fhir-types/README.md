# Types FHIR

Types FHIR R4 (4.0.1) des **seuls champs exportés** par `services/api/src/modules/fhir/` (ticket P7-03). Écrits à la main avec
`zod` : le même schéma donne le type TypeScript et le contrôle fait avant chaque envoi.

- Un champ absent des schémas est **refusé** : une donnée ajoutée par erreur ne peut pas sortir.
- Contrôles : champs obligatoires, listes de valeurs, format des dates (année seule permise), des références et des codes, et quelques règles
  de la norme (période dans le bon ordre, nombre de réponses d'un `Bundle`, référence du bon type).
- **Ce n'est pas le validateur officiel de HL7**, qui n'a pas été lancé. À faire avant de brancher un partenaire.
