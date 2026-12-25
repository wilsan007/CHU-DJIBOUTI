-- P4-03 : suivi de l'enfant de la naissance à 5 ans (mesures, examens, développement, prévention).
create schema childhealth;

create table childhealth.visits (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null,
  visited_on date not null,
  reason text not null check (reason in ('routine', 'illness', 'control')),
  weight_g integer,
  height_cm numeric(4, 1),
  -- Périmètre crânien (tour de tête) et périmètre du bras.
  head_cm numeric(4, 1),
  arm_mm integer,
  temperature numeric(3, 1),
  feeding text check (feeding in ('breast', 'mixed', 'formula', 'complementary', 'family')),
  oedema boolean,
  observations text,
  next_visit_on date,
  recorded_at timestamptz not null default now(),
  recorded_by text not null,
  recorded_by_name text,
  voided_at timestamptz,
  voided_by text,
  void_reason text,
  check ((voided_at is null) = (void_reason is null))
);
create index visits_patient_idx on childhealth.visits (patient_id, visited_on);

-- Liste de NOMS d'examens et d'étapes du développement. Les âges prévus sont VIDES : un pédiatre les saisit et les valide.
create table childhealth.items (
  code text primary key check (code ~ '^[a-z0-9_]{2,40}$'),
  category text not null check (category in ('birth', 'screening', 'physical', 'development', 'prevention')),
  position integer not null,
  label_fr text not null,
  label_ar text not null,
  active boolean not null default true,
  from_days integer check (from_days >= 0),
  to_days integer check (to_days >= from_days),
  validated_by text,
  validated_on date,
  check ((from_days is null) = (validated_by is null) and (validated_by is null) = (validated_on is null)),
  check (from_days is not null or to_days is null)
);
insert into childhealth.items (category, position, code, label_fr, label_ar) values
  ('birth', 1, 'birth_general', 'Aspect général, tonus et cri', 'المظهر العام والتوتر العضلي والبكاء'),
  ('birth', 2, 'birth_reflexes', 'Réflexes du nouveau-né (succion, Moro, agrippement, marche)', 'منعكسات المولود (المص، مورو، القبض، المشي)'),
  ('birth', 3, 'birth_head', 'Crâne, fontanelles et sutures', 'الجمجمة واليوافيخ والدروز'),
  ('birth', 4, 'birth_eyes', 'Yeux (lueur pupillaire)', 'العينان (انعكاس الحدقة)'),
  ('birth', 5, 'birth_mouth', 'Bouche et palais', 'الفم والحنك'),
  ('birth', 6, 'birth_heart', 'Cœur et pouls fémoraux', 'القلب والنبض الفخذي'),
  ('birth', 7, 'birth_lungs', 'Respiration et poumons', 'التنفس والرئتان'),
  ('birth', 8, 'birth_abdomen', 'Abdomen et cordon', 'البطن والسرة'),
  ('birth', 9, 'birth_genitals', 'Organes génitaux et anus', 'الأعضاء التناسلية والشرج'),
  ('birth', 10, 'birth_hips', 'Hanches', 'الوركان'),
  ('birth', 11, 'birth_limbs', 'Membres, mains et pieds', 'الأطراف واليدان والقدمان'),
  ('birth', 12, 'birth_spine', 'Dos et colonne vertébrale', 'الظهر والعمود الفقري'),
  ('birth', 13, 'birth_skin', 'Peau et jaunisse', 'الجلد واليرقان'),
  ('birth', 14, 'birth_output', 'Première urine et premières selles', 'أول بول وأول براز'),
  ('screening', 1, 'screen_hearing', 'Dépistage de l''audition', 'فحص السمع'),
  ('screening', 2, 'screen_vision', 'Dépistage de la vue', 'فحص البصر'),
  ('screening', 3, 'screen_oxygen', 'Saturation en oxygène (dépistage cardiaque)', 'تشبع الأكسجين (فحص القلب)'),
  ('screening', 4, 'screen_thyroid', 'Hypothyroïdie congénitale (goutte de sang)', 'قصور الدرقية الخلقي (عينة دم)'),
  ('screening', 5, 'screen_metabolic', 'Autres maladies métaboliques (goutte de sang)', 'أمراض الاستقلاب الأخرى (عينة دم)'),
  ('screening', 6, 'screen_haemoglobin', 'Drépanocytose et autres hémoglobines', 'فقر الدم المنجلي واعتلالات الهيموغلوبين'),
  ('screening', 7, 'screen_bilirubin', 'Dosage de la bilirubine', 'قياس البيليروبين'),
  ('screening', 8, 'screen_glucose', 'Glycémie du nouveau-né', 'سكر الدم عند المولود'),
  ('screening', 9, 'screen_anaemia', 'Anémie', 'فقر الدم'),
  ('screening', 10, 'screen_infections', 'Infections transmises par la mère', 'العدوى المنقولة من الأم'),
  ('screening', 11, 'screen_tuberculosis', 'Contact avec la tuberculose', 'مخالطة مريض بالسل'),
  ('physical', 1, 'exam_general', 'Examen général', 'الفحص العام'),
  ('physical', 2, 'exam_heart_lungs', 'Cœur et poumons', 'القلب والرئتان'),
  ('physical', 3, 'exam_abdomen', 'Abdomen', 'البطن'),
  ('physical', 4, 'exam_head', 'Tête et fontanelles', 'الرأس واليوافيخ'),
  ('physical', 5, 'exam_eyes', 'Yeux et regard', 'العينان والنظر'),
  ('physical', 6, 'exam_ears', 'Oreilles et audition', 'الأذنان والسمع'),
  ('physical', 7, 'exam_teeth', 'Dents et bouche', 'الأسنان والفم'),
  ('physical', 8, 'exam_hips_walk', 'Hanches, jambes et marche', 'الوركان والساقان والمشي'),
  ('physical', 9, 'exam_skin', 'Peau', 'الجلد'),
  ('physical', 10, 'exam_nutrition', 'État nutritionnel', 'الحالة الغذائية'),
  ('physical', 11, 'exam_neuro', 'Tonus et réflexes', 'التوتر العضلي والمنعكسات'),
  ('physical', 12, 'exam_genitals', 'Organes génitaux', 'الأعضاء التناسلية'),
  ('development', 1, 'dev_eye_contact', 'Fixe et suit du regard', 'يثبت نظره ويتابع بعينيه'),
  ('development', 2, 'dev_sound', 'Réagit aux sons', 'يستجيب للأصوات'),
  ('development', 3, 'dev_smile', 'Sourit en réponse', 'يبتسم استجابة'),
  ('development', 4, 'dev_head', 'Tient sa tête', 'يثبت رأسه'),
  ('development', 5, 'dev_grasp', 'Attrape un objet', 'يمسك شيئًا'),
  ('development', 6, 'dev_roll', 'Se retourne', 'يتقلب'),
  ('development', 7, 'dev_sit', 'Tient assis sans appui', 'يجلس دون سند'),
  ('development', 8, 'dev_babble', 'Babille', 'يناغي'),
  ('development', 9, 'dev_crawl', 'Se déplace au sol', 'يتنقل على الأرض'),
  ('development', 10, 'dev_stand', 'Se met debout avec appui', 'يقف مستندًا'),
  ('development', 11, 'dev_pinch', 'Prend un petit objet entre deux doigts', 'يلتقط شيئًا صغيرًا بإصبعين'),
  ('development', 12, 'dev_walk', 'Marche seul', 'يمشي وحده'),
  ('development', 13, 'dev_words', 'Dit ses premiers mots', 'ينطق كلماته الأولى'),
  ('development', 14, 'dev_understands', 'Comprend une consigne simple', 'يفهم أمرًا بسيطًا'),
  ('development', 15, 'dev_run', 'Court', 'يركض'),
  ('development', 16, 'dev_phrase', 'Associe deux mots', 'يركب كلمتين'),
  ('development', 17, 'dev_eats', 'Mange seul', 'يأكل وحده'),
  ('development', 18, 'dev_sentences', 'Fait des phrases', 'يكوّن جملًا'),
  ('development', 19, 'dev_plays', 'Joue avec les autres enfants', 'يلعب مع الأطفال الآخرين'),
  ('development', 20, 'dev_draws', 'Dessine un rond', 'يرسم دائرة'),
  ('development', 21, 'dev_toilet', 'Est propre le jour', 'يتحكم في التبول نهارًا'),
  ('development', 22, 'dev_dress', 'S''habille avec de l''aide', 'يلبس بمساعدة'),
  ('prevention', 1, 'prev_vitamin_k', 'Vitamine K', 'فيتامين ك'),
  ('prevention', 2, 'prev_eye_care', 'Soin des yeux à la naissance', 'العناية بالعينين عند الولادة'),
  ('prevention', 3, 'prev_cord', 'Soin du cordon', 'العناية بالسرة'),
  ('prevention', 4, 'prev_breastfeeding', 'Conseil sur l''allaitement', 'إرشاد حول الرضاعة الطبيعية'),
  ('prevention', 5, 'prev_vitamin_a', 'Vitamine A', 'فيتامين أ'),
  ('prevention', 6, 'prev_iron', 'Fer', 'الحديد'),
  ('prevention', 7, 'prev_deworming', 'Déparasitage', 'علاج الديدان'),
  ('prevention', 8, 'prev_nets', 'Moustiquaire imprégnée', 'ناموسية مشبعة'),
  ('prevention', 9, 'prev_accidents', 'Conseil sur les accidents domestiques', 'إرشاد حول الحوادث المنزلية');

create table childhealth.results (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null,
  item_code text not null references childhealth.items (code),
  done_on date not null,
  -- Examens : normal, abnormal, recheck. Développement : acquired, not_yet, recheck. Prévention : done, refused.
  result text not null check (result in ('normal', 'abnormal', 'recheck', 'acquired', 'not_yet', 'done', 'refused')),
  detail text,
  recorded_at timestamptz not null default now(),
  recorded_by text not null,
  recorded_by_name text,
  voided_at timestamptz,
  voided_by text,
  void_reason text,
  check ((voided_at is null) = (void_reason is null))
);
create index results_patient_idx on childhealth.results (patient_id, item_code, done_on);

-- Courbes de référence importées par le CHU (source à choisir, D-07). Vide : seules les mesures de l'enfant s'affichent.
create table childhealth.growth_references (
  indicator text not null check (indicator in ('weight', 'height', 'head')),
  sex text not null check (sex in ('female', 'male')),
  age_days integer not null check (age_days between 0 and 2200),
  low numeric not null,
  median numeric not null,
  high numeric not null,
  source text not null,
  validated_by text not null,
  validated_on date not null,
  primary key (indicator, sex, age_days),
  check (low < median and median < high)
);

revoke all on schema childhealth from public;
revoke all on all tables in schema childhealth from public;
grant usage on schema childhealth to chu_app;
grant select, insert on childhealth.visits, childhealth.results to chu_app;
grant update (voided_at, voided_by, void_reason) on childhealth.visits, childhealth.results to chu_app;
grant select on childhealth.items to chu_app;
grant update (active, from_days, to_days, validated_by, validated_on) on childhealth.items to chu_app;
grant select, insert, delete on childhealth.growth_references to chu_app;
