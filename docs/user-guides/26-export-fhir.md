# Export de données vers une autre application (FHIR)

## Français

Pour la direction et l'administrateur. **Il n'y a pas d'écran** : l'export relie deux logiciels. Il est **éteint** à la livraison.

### À quoi il sert

Une application autorisée (un autre hôpital, le ministère) lit les données d'un patient dont elle connaît le numéro de dossier. Elle ne peut rien
modifier et ne reçoit jamais la liste des patients.

### Avant de l'allumer

1. La direction décide par écrit : quel partenaire, quelles données, pour quel usage, jusqu'à quand.
2. La direction médicale répond aux questions Q52 et Q53 (`docs/questions.md`).
3. Le service informatique suit `docs/runbooks/export-fhir.md`.

### Ce qui sort, ce qui ne sort pas

| Sort                                                               | Ne sort jamais                                       |
| ------------------------------------------------------------------ | ---------------------------------------------------- |
| nom, sexe, naissance (l'année seule si l'âge est estimé)           | téléphone, notes, nom des soignants, factures        |
| passages, séjours, constantes, allergies, diagnostics, médicaments | tout passage en psychiatrie, formulaires spécialisés |
| compte rendu d'imagerie                                            | images, compte rendu non rendu                       |
| analyses **validées**, si la direction l'a autorisé                | analyses non validées                                |
|                                                                    | décès et cause du décès                              |

### Arrêter l'export tout de suite

Écran **« Comptes »** : désactivez le compte `service-account-chu-fhir-export`. La lecture suivante est refusée. Prévenez ensuite le service informatique.

### Contrôler

Chaque lecture est enregistrée. L'écran **« Sécurité »** prévient si ce compte ouvre trop de dossiers. **Ne donnez jamais ce compte à une personne.**

## العربية

للإدارة ومسؤول الحسابات. **لا توجد شاشة**: التصدير يربط بين برنامجين. وهو **متوقف** عند التسليم.

### فائدته

يقرأ برنامج مصرّح له (مستشفى آخر، الوزارة) بيانات مريض يعرف رقم ملفه. لا يستطيع تعديل أي شيء، ولا يستلم قائمة المرضى أبدًا.

### قبل التشغيل

1. تقرر الإدارة كتابيًا: أي شريك، وأي بيانات، ولأي غرض، وحتى متى.
2. تجيب الإدارة الطبية عن السؤالين Q52 و Q53 ‏(`docs/questions.md`).
3. يتبع قسم المعلوماتية الدليل `docs/runbooks/export-fhir.md`.

### ما يخرج وما لا يخرج

| يخرج                                                       | لا يخرج أبدًا                                 |
| ---------------------------------------------------------- | --------------------------------------------- |
| الاسم والجنس والميلاد (السنة فقط إذا كان العمر تقديريًا)   | الهاتف والملاحظات وأسماء المعالجين والفواتير  |
| الزيارات والإقامات والقياسات والحساسية والتشخيصات والأدوية | كل زيارة في الطب النفسي، والاستمارات المتخصصة |
| تقرير التصوير                                              | الصور، والتقرير غير المكتمل                   |
| التحاليل **المصادق عليها** إذا سمحت الإدارة                | التحاليل غير المصادق عليها                    |
|                                                            | الوفاة وسببها                                 |

### إيقاف التصدير فورًا

شاشة **«الحسابات»**: عطّل الحساب `service-account-chu-fhir-export`. تُرفض القراءة التالية. ثم أبلغ قسم المعلوماتية.

### المراقبة

تُسجَّل كل قراءة. تنبّه شاشة **«الأمان»** إذا فتح هذا الحساب ملفات كثيرة. **لا تعطِ هذا الحساب لأي شخص أبدًا.**
