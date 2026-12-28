# Export FHIR en lecture

Une autre application lit, par l'API, les données **d'un patient à la fois**, au format FHIR R4 (JSON). Elle ne peut rien écrire.
C'est une sortie de données de santé : elle est livrée **éteinte**, avec deux verrous (réglage de l'API, compte Keycloak désactivé).

## Avant d'allumer

1. Accord écrit de la direction : quel partenaire, quelles données, pour quel usage, jusqu'à quand. Réponses aux questions Q52 et Q53.
2. Passage du **validateur officiel de HL7** sur des réponses faites avec des patients fictifs. Il n'a pas encore été lancé.

## Allumer

1. Console Keycloak, domaine `chu`, client `chu-fhir-export` : activez-le, puis « Credentials », « Regenerate ». Rangez le secret dans le coffre.
   Un Keycloak installé avant cette version n'a pas ce client. Créez alors :
   - le rôle `fhir` ;
   - le client confidentiel `chu-fhir-export`, « Service accounts » seul, « Full scope allowed » décoché, avec un « Audience mapper » `chu-api` ;
   - le rôle `fhir`, et lui seul, dans « Service account roles » et dans la portée (« Scope ») du client.
2. Variables de l'API, puis redémarrage :

   | Variable           | Valeur                                                                                                           |
   | ------------------ | ---------------------------------------------------------------------------------------------------------------- |
   | `FHIR_BASE_URL`    | adresse publique complète, terminée par `/api/fhir`. Vide : export éteint. En production, https est obligatoire. |
   | `FHIR_LAB_RESULTS` | `true` : résultats d'analyses **validés** aussi, seulement après l'accord demandé en Q53. Vide : fermés.         |

3. Dans Nginx, n'ouvrez `/api/fhir/` qu'à l'adresse du partenaire (`allow` puis `deny all`).

## Éteindre

- **Tout de suite** : écran « Comptes », désactivez `service-account-chu-fhir-export` (visible après sa première lecture). La requête suivante est refusée.
- **Pour de bon** : videz `FHIR_BASE_URL`, redémarrez l'API, désactivez le client dans Keycloak.

## Ce qui est offert

| Adresse                                        | Réponse                                                                                      |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `GET /api/fhir/metadata`                       | `CapabilityStatement` : ce que ce serveur offre                                              |
| `GET /api/fhir/Patient?identifier=000123`      | le patient qui porte ce numéro de dossier exact (`_id` : par identifiant)                    |
| `GET /api/fhir/<type>/<id>`                    | une ressource                                                                                |
| `GET /api/fhir/<type>?patient=<id>[&_count=…]` | un `Bundle`, du plus récent au plus ancien ; 50 par page, 200 au plus. Suivez le lien `next` |

Types : `Patient`, `Encounter`, `Observation`, `Condition`, `AllergyIntolerance`, `MedicationRequest`, `DiagnosticReport`.
Pas de liste de patients ni de recherche par nom. Un critère inconnu est refusé (400). Les erreurs sont des `OperationOutcome`.

Particularités à donner au partenaire :

- **Âge estimé** : `birthDate` ne contient que l'année, avec l'extension `urn:x-chu:age-estime`.
- **Dossier fusionné** : demander l'ancien renvoie le dossier conservé, avec `link`. L'`id` reçu n'est donc pas toujours celui demandé.
- **Codes** : ceux du CHU ont leur propre système (`urn:x-chu:…`), provisoire (Q52). LOINC n'est donné que pour les analyses, avec le code du catalogue
  du laboratoire. Les constantes n'ont pas de code LOINC : le profil « vital signs » de HL7 n'est donc pas respecté.
- **Gravité d'une allergie** : en note, car FHIR la rattache à une réaction que le CHU n'enregistre pas.

## Ce qui ne sort jamais

- Un résultat d'analyse non validé, une consultation non clôturée, un compte rendu d'imagerie non rendu, une allergie ou un relevé annulé ou corrigé.
- Tout ce qui dépend d'un passage en **psychiatrie** (service `PSY`, ou lit d'une unité de psychiatrie même après un transfert), et les diagnostics `F…`
  (troubles mentaux dans la CIM-10) écrits par un autre service.
- Les formulaires spécialisés, notes, motifs, comptes rendus d'hospitalisation et d'opération, pièces jointes et images.
- Un décès et sa cause ; le téléphone ; le nom des soignants ; le payeur et les montants.

Les allergies actives sortent toujours, même notées en psychiatrie : les taire serait dangereux.

La réponse ne dit pas qu'une donnée est protégée : elle répond comme si elle n'existait pas. **Une absence ne prouve donc rien** ; prévenez le partenaire.

**Limite connue** : le logiciel ne lit pas les textes libres. Un compte rendu d'imagerie ou une consigne de médicament peut citer une information sensible.
Un psychotrope prescrit hors de la psychiatrie sort aussi (Q53).

## Surveiller

- Chaque lecture laisse une ligne `fhir.read` au journal d'audit : compte, type, dossier, heure. Si cette ligne ne peut pas s'écrire, rien ne sort.
- L'écran « Sécurité » signale ce compte comme un agent quand il ouvre un nombre inhabituel de dossiers.
- Une réponse 500 « Référence à donner au support » : cherchez ce numéro dans le journal de l'API. Une ressource refusée par notre contrôle est
  nommée par son type et son champ, sans valeur.
