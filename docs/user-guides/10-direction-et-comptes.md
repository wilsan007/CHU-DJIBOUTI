# Fiche 10 · Direction et administrateur des comptes

## Français

**Direction · Écran « Direction » (tableau de bord)**

- Choisissez le **jour**. Vous voyez **uniquement des chiffres** (aucun nom de patient) : admissions, demandes libérées par la
  caisse, **urgences à régulariser**, encaissé / avoirs / net par mode de paiement, stocks sous le seuil et lots périmés, attente
  moyenne, analyses en cours, lits occupés, agents en activité / de garde / en congé.
- **Lits par service** : chaque service montre ses lits occupés et libres. Cliquez sur un service pour voir ses **étages** et ses
  **chambres**. Les **box des urgences** sont sur leur propre ligne et ne sont pas comptés dans les lits d'hospitalisation. Les lits
  montrent toujours la situation du moment, même si vous choisissez un autre jour.
- **Mobilier, informatique et véhicules** : nombre de biens par service, combien sont **hors service** ou avec un défaut, pannes à traiter. Situation du
  moment, sans le détail des biens (fiche 16).
- **Statistiques par service** (bas de l'écran) : choisissez la période ; par service : consultations, actes terminés et
  délai moyen entre le paiement et la réalisation. Ce sont des **chiffres agrégés**, sans aucun nom de patient.
- **Rapport de recettes** : par jour, service, caisse ou mode de paiement, avec les avoirs et le net ; « Télécharger (tableur) »
  donne le fichier. Dessous, **toutes les caisses** de la période : encaissé, espèces attendues, comptées, écart, fiche de clôture.
- **Écran « Créances »** : ce que doit chaque organisme, l'ancienneté et les bordereaux, avec les **numéros de facture** et jamais un nom de patient.
  Le mode d'emploi est dans la [fiche 2](02-caisse.md).
- **Sorties à autoriser** (en haut, seulement s'il y en a) : le médecin a ordonné la sortie mais une facture reste impayée. Vérifiez le numéro de séjour
  avec le service, écrivez le **motif**, puis **« Autoriser la sortie »** : le lit est libéré et la somme reste due. Seule la direction a ce droit.
- **Sommes dues par les patients** : nombre, montant et ancienneté des dettes, sans aucun nom. La caisse les encaisse.

**Administrateur · Écran « Comptes »**

- **Désactiver** un compte (**motif obligatoire**) : l'accès est coupé **tout de suite dans tous les modules**, même avec une
  session déjà ouverte. **Réactiver** le rétablit.
- **Changer le rôle** (médecin, caissier, laboratoire…) ou **créer un compte** (identifiant, e-mail, rôle, mot de passe temporaire
  de 12 caractères au moins à changer à la première connexion).
- Un compte n'apparaît dans la liste qu'après sa première connexion.
- **Réinitialiser le téléphone** d'une personne qui l'a perdu, et écran « Sécurité » : [fiche 20](20-securite.md).
- **Catalogues → onglet « Formulaires »** : validez un formulaire d'examen spécialisé avec le **nom du médecin référent** et la
  date, ou retirez-le. Une modification de contenu crée une nouvelle version à valider (fiche 12).
- **Catalogues → onglet « Services »** : cochez **« Rendez-vous en ligne »** pour les services où les patients peuvent réserver
  eux-mêmes depuis leur espace.
- **Catalogues → onglet « Lits »** : rangez chaque lit dans son **service**, son **étage** et sa **chambre**, ajoutez-en un ou
  désactivez-le (impossible tant qu'il est occupé). Un lit sans étage apparaît sous « Étage non précisé ».
- **Catalogues → onglet « Modèles de consultation »** : textes proposés au début d'une consultation, pour un service ou pour tous. Un modèle
  retiré n'est plus proposé ; les consultations déjà faites ne changent pas.
- **Catalogues → onglets « Interactions », « Posologies », « Seuils des constantes »** : saisissez seulement des valeurs **validées**, avec le
  nom de la personne et la date.
  - Une interaction arrête la signature de l'ordonnance jusqu'à une justification. « Sans effet » : aucun médicament ne porte cette classe.
  - « Exemple, à valider » : seuil livré avec le logiciel, que personne n'a encore validé. Un seuil modifié s'applique dès la mesure suivante.

**À retenir** : donner à chacun **le rôle minimal** ; jamais de compte partagé ; retirer l'accès d'un agent qui part le jour même.

**Écran : « Registre des patients » (administrateur)**

- **Doublons** : l'écran propose les dossiers qui se ressemblent. « Comparer » montre les deux côte à côte.
  - Même personne : choisissez le dossier à garder, écrivez le motif, puis « Fusionner ». **Une fusion ne se défait pas.** L'ancien
    numéro reste valable et ouvre le dossier gardé ; les soins des deux dossiers s'y retrouvent.
  - Personnes différentes (des jumeaux par exemple) : « Ce sont deux personnes ». La paire n'est plus proposée.
  - Refusé : une mère et son enfant, ou deux dossiers qui ont chacun un séjour en cours.
- **Import** : pour reprendre un ancien registre. Téléchargez le modèle, remplissez une ligne par patient, enregistrez en CSV. Les dates
  s'écrivent JJ/MM/AAAA ou AAAA-MM-JJ. « Essayer le fichier » n'enregistre rien et montre les lignes à corriger et les doublons
  possibles. « Importer » crée le reste. Le même fichier peut être rejoué : les patients déjà repris sont laissés tels quels.

## العربية

**الإدارة · شاشة «الإدارة» (لوحة القيادة)**

- اختر **اليوم**. ترى **أرقامًا فقط** (بلا أسماء مرضى): الإدخالات، الطلبات المحرَّرة من الصندوق، **الحالات الحرجة للتسوية**، المحصَّل /
  الإشعارات الدائنة / الصافي حسب طريقة الدفع، المخزون دون الحد والدفعات المنتهية، متوسط الانتظار، التحاليل الجارية، الأسرّة المشغولة،
  الموظفون العاملون / المناوبون / في إجازة.
- **الأسرّة حسب القسم**: يعرض كل قسم أسرّته المشغولة والشاغرة. اضغط على القسم لرؤية **طوابقه** و**غرفه**. **غرف فحص الطوارئ** في سطر
  مستقل ولا تُحسب ضمن أسرّة الإيواء. تعرض الأسرّة دائمًا الوضع الحالي حتى لو اخترت يومًا آخر.
- **الأثاث والمعلوماتية والمركبات**: عدد الممتلكات في كل قسم، وعدد ما هو **خارج الخدمة** أو به خلل، والأعطال للمعالجة. الوضع الحالي فقط، دون
  تفاصيل الممتلكات (البطاقة ١٦).
- **إحصائيات حسب المصلحة** (أسفل الشاشة): اختر الفترة؛ لكل مصلحة: الاستشارات، الإجراءات المنجزة، ومتوسط المدة بين الدفع والإنجاز.
  هذه **أرقام مجمعة** دون أي اسم مريض.
- **تقرير الإيرادات**: حسب اليوم أو القسم أو الصندوق أو طريقة الدفع، مع الإشعارات الدائنة والصافي؛ «تنزيل (جدول بيانات)» يعطي الملف.
  وتحته **كل صناديق** الفترة: المحصَّل، النقد المنتظر والمعدود، الفارق، بطاقة الإغلاق.
- **شاشة «المستحقات»**: ما على كل جهة ضامنة وأقدميته والكشوف، مع **أرقام الفواتير** دون أي اسم مريض. طريقة الاستعمال في [البطاقة 2](02-caisse.md).
- **حالات خروج تنتظر الإذن** (في الأعلى، عند وجودها فقط): أمر الطبيب بالخروج لكن فاتورة ما زالت غير مدفوعة. تحقّق من رقم الإقامة مع المصلحة، اكتب **السبب**، ثم
  **«السماح بالخروج»**: يُحرَّر السرير ويبقى المبلغ مستحقًا. هذا الحق للإدارة وحدها.
- **المبالغ المستحقة على المرضى**: عدد الديون ومبلغها وأقدميتها، دون أي اسم. يحصّلها الصندوق.

**مسؤول الحسابات · شاشة «الحسابات»**

- **تعطيل** حساب (**السبب إلزامي**): ينقطع الدخول **فورًا في كل الوحدات** حتى مع جلسة مفتوحة. **إعادة التفعيل** تعيده.
- **تغيير الدور** (طبيب، أمين صندوق، مختبر…) أو **إنشاء حساب** (معرّف، بريد إلكتروني، دور، كلمة مرور مؤقتة من 12 حرفًا على الأقل
  تُغيَّر عند أول دخول).
- لا يظهر الحساب في القائمة إلا بعد أول دخول له.
- **إعادة ضبط هاتف** من أضاع هاتفه، وشاشة «الأمان»: [البطاقة 20](20-securite.md).
- **الفهارس ← تبويب «النماذج»**: اعتمد استمارة فحص تخصصي باسم **الطبيب المرجعي** والتاريخ، أو اسحبها. كل تعديل في المحتوى ينشئ
  إصدارًا جديدًا يحتاج إلى اعتماد (البطاقة ١٢).
- **الفهارس ← تبويب «المصالح»**: فعّل **«مواعيد عبر الإنترنت»** للمصالح التي يستطيع المرضى الحجز فيها بأنفسهم.
- **الفهارس ← تبويب «الأسرّة»**: رتّب كل سرير في **قسمه** و**طابقه** و**غرفته**، أو أضف سريرًا أو عطّله (غير ممكن ما دام مشغولًا).
- **الفهارس ← تبويب «نماذج الاستشارة»**: نصوص تُقترح عند بدء الاستشارة، لخدمة واحدة أو لكل الخدمات. النموذج المسحوب لا يُقترح بعد ذلك،
  ولا تتغير الاستشارات السابقة.
- **الفهارس ← تبويبات «التداخلات الدوائية» و«الجرعات المعتمدة» و«حدود العلامات الحيوية»**: أدخل فقط قيما **معتمدة**، مع اسم الشخص والتاريخ.
  - يوقف التداخل توقيع الوصفة حتى كتابة مبرر. «بلا أثر»: لا يحمل أي دواء هذه الفئة.
  - «مثال، بانتظار الاعتماد»: حد مرفق بالبرنامج لم يعتمده أحد بعد. يُطبَّق الحد المعدَّل ابتداءً من القياس التالي.

**للتذكير**: امنح كل شخص **أدنى دور لازم**؛ لا حساب مشترك؛ اسحب صلاحية الموظف المغادر في اليوم نفسه.

**الشاشة: «سجل المرضى» (المدير)**

- **الملفات المكررة**: تقترح الشاشة الملفات المتشابهة. «مقارنة» تعرض الملفين جنبًا إلى جنب.
  - الشخص نفسه: اختر الملف الذي يُحتفظ به واكتب السبب ثم «دمج». **لا يمكن التراجع عن الدمج.** يبقى الرقم القديم صالحًا ويفتح الملف
    المحتفظ به، وتُجمع فيه رعاية الملفين.
  - شخصان مختلفان (توأمان مثلًا): «هما شخصان مختلفان»، فلا يُقترح الملفان مجددًا.
  - مرفوض: دمج أم مع طفلها، أو ملفين لكل منهما إقامة جارية.
- **الاستيراد**: لنقل سجل قديم. نزّل النموذج واكتب سطرًا لكل مريض واحفظه بصيغة CSV. «تجربة الملف» لا تحفظ شيئًا وتُظهر الأسطر التي يجب
  تصحيحها والتكرارات المحتملة. «استيراد» ينشئ الباقي. يمكن إعادة الملف نفسه: المرضى المستوردون سابقًا يُتركون كما هم.
