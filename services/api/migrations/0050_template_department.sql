-- P9-07 : rattacher un modèle de consultation à un service. Sans service, le modèle reste commun à tous les services.
alter table clinical.templates
  add column department_code text check (department_code is null or length(department_code) between 1 and 12);
create index templates_department_idx on clinical.templates (department_code);
