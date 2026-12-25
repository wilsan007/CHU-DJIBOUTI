import { z } from "zod";
import { DomainError } from "../../errors.ts";

/**
 * Définition d'un formulaire d'examen spécialisé et contrôle des réponses. Fonctions pures : ni base, ni réseau.
 *
 * `min` et `max` sont des bornes de saisie qui découlent de la définition de la mesure (un pourcentage va de 0 à 100, le
 * score de Glasgow de 3 à 15). Ce ne sont jamais des seuils médicaux : aucun ne dit si une valeur est normale.
 */
const code = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);
const text = z.string().trim().min(1).max(200);
const Option = z.object({ code, fr: text, ar: text });
const FieldSchema = z.object({
  code,
  type: z.enum(["number", "text", "choice", "multi", "bool", "date", "teeth"]),
  fr: text,
  ar: text,
  unit: z.string().trim().min(1).max(20).optional(),
  min: z.number().finite().optional(),
  max: z.number().finite().optional(),
  options: z.array(Option).min(2).max(40).optional(),
  /** Une réponse pour la droite et une pour la gauche (œil, oreille, membre). */
  sides: z.boolean().optional(),
  required: z.boolean().optional(),
});
const SectionSchema = z.object({ fr: text, ar: text, fields: z.array(FieldSchema).min(1).max(40) });

export const FormDefinitionSchema = z
  .object({
    code: z.string().regex(/^[A-Z][A-Z0-9_-]{1,29}$/),
    fr: text,
    ar: text,
    departments: z.array(z.string().min(1).max(12)).max(40).default([]),
    acts: z.array(z.string().min(1).max(30)).max(60).default([]),
    sections: z.array(SectionSchema).min(1).max(20),
  })
  .superRefine((form, ctx) => {
    const problem = (path: string, message: string): void =>
      ctx.addIssue({ code: "custom", path: [path], message });
    if (form.departments.length + form.acts.length === 0)
      problem("departments", "au moins un service ou un acte");
    const seen = new Set<string>();
    for (const f of form.sections.flatMap((s) => s.fields)) {
      if (seen.has(f.code)) problem(f.code, "code de champ en double");
      seen.add(f.code);
      const needsOptions = f.type === "choice" || f.type === "multi" || f.type === "teeth";
      if (needsOptions !== Boolean(f.options)) problem(f.code, "options : choice, multi et teeth");
      if (f.options && new Set(f.options.map((o) => o.code)).size !== f.options.length)
        problem(f.code, "option en double");
      if (f.type !== "number" && (f.unit ?? f.min ?? f.max) !== undefined)
        problem(f.code, "unité et bornes : champ number seulement");
      if (f.min !== undefined && f.max !== undefined && f.min >= f.max)
        problem(f.code, "min doit être inférieur à max");
      if (f.sides && (f.type === "teeth" || f.type === "date"))
        problem(f.code, "sides : pas pour teeth ni date");
    }
  });

export type FormDefinition = z.output<typeof FormDefinitionSchema>;
export type FormField = FormDefinition["sections"][number]["fields"][number];
export type Answers = Record<string, unknown>;

export const SIDES = ["right", "left"] as const;

/** Numéros de dents de la notation internationale (FDI) : 1 à 4 pour les dents définitives, 5 à 8 pour les dents de lait. */
export const TEETH: ReadonlySet<string> = new Set(
  [1, 2, 3, 4, 5, 6, 7, 8].flatMap((quadrant) =>
    Array.from({ length: quadrant <= 4 ? 8 : 5 }, (_, i) => `${quadrant}${i + 1}`),
  ),
);

const fieldsOf = (form: FormDefinition): FormField[] => form.sections.flatMap((s) => s.fields);

const isMap = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Une réponse vide (champ effacé) n'est pas enregistrée ; une réponse fausse est refusée avec le nom du champ. */
export function checkAnswers(form: FormDefinition, raw: Record<string, unknown>): Answers {
  const issues: { path: string; message: string }[] = [];
  const known = new Map(fieldsOf(form).map((f) => [f.code, f]));
  for (const key of Object.keys(raw))
    if (!known.has(key)) issues.push({ path: key, message: "champ inconnu" });

  const refuse = (path: string, message: string): undefined => {
    issues.push({ path, message });
    return undefined;
  };
  const picked = (f: FormField, value: unknown, path: string): string[] | undefined => {
    if (!Array.isArray(value)) return refuse(path, "liste attendue");
    const allowed = new Set(f.options?.map((o) => o.code));
    if (value.some((v) => typeof v !== "string" || !allowed.has(v)))
      return refuse(path, "choix inconnu");
    const list = [...new Set(value as string[])];
    return list.length > 0 ? list : undefined;
  };
  const one = (f: FormField, value: unknown, path: string): unknown => {
    if (value === undefined || value === null || value === "") return undefined;
    switch (f.type) {
      case "number":
        if (typeof value !== "number" || !Number.isFinite(value))
          return refuse(path, "nombre attendu");
        if ((f.min !== undefined && value < f.min) || (f.max !== undefined && value > f.max))
          return refuse(path, `valeur hors des bornes (${f.min ?? "…"} à ${f.max ?? "…"})`);
        return value;
      case "text":
        if (typeof value !== "string") return refuse(path, "texte attendu");
        if (value.length > 5000) return refuse(path, "5000 caractères au plus");
        return value.trim() || undefined;
      case "choice":
        return f.options?.some((o) => o.code === value) ? value : refuse(path, "choix inconnu");
      case "multi":
        return picked(f, value, path);
      case "bool":
        return typeof value === "boolean" ? value : refuse(path, "oui ou non attendu");
      case "date":
        return z.iso.date().safeParse(value).success ? value : refuse(path, "date attendue");
      case "teeth": {
        if (!isMap(value)) return refuse(path, "dents attendues");
        const teeth: Record<string, string[]> = {};
        for (const [tooth, states] of Object.entries(value)) {
          if (!TEETH.has(tooth)) return refuse(path, `dent inconnue : ${tooth}`);
          const list = picked(f, states, path);
          if (list) teeth[tooth] = list;
        }
        return Object.keys(teeth).length > 0 ? teeth : undefined;
      }
    }
  };

  const clean: Answers = {};
  for (const f of known.values()) {
    const value = raw[f.code];
    let kept: unknown;
    if (f.sides && value !== undefined && value !== null) {
      if (!isMap(value) || Object.keys(value).some((k) => k !== "right" && k !== "left"))
        refuse(f.code, "droite et gauche attendues");
      else {
        const sides = Object.fromEntries(
          SIDES.flatMap((side) => {
            const v = one(f, value[side], `${f.code}.${side}`);
            return v === undefined ? [] : [[side, v]];
          }),
        );
        if (Object.keys(sides).length > 0) kept = sides;
      }
    } else if (!f.sides) kept = one(f, value, f.code);
    if (kept !== undefined) clean[f.code] = kept;
    else if (f.required && !issues.some((i) => i.path.startsWith(f.code)))
      issues.push({ path: f.code, message: "réponse obligatoire" });
  }
  if (issues.length > 0)
    throw new DomainError("validation_error", "Certaines réponses sont invalides.", 400, {
      issues,
    });
  if (Object.keys(clean).length === 0)
    throw new DomainError("empty_form", "Remplissez au moins un champ.", 400);
  return clean;
}

export interface AnswerLine {
  labelFr: string;
  labelAr: string;
  valueFr: string;
  valueAr: string;
}

/** Réponses en toutes lettres, dans l'ordre du formulaire : pour l'historique et les comptes rendus. */
export function describeAnswers(form: FormDefinition, answers: Answers): AnswerLine[] {
  const say = (f: FormField, value: unknown, lang: "fr" | "ar"): string => {
    const option = (c: string): string => f.options?.find((o) => o.code === c)?.[lang] ?? c;
    if (typeof value === "boolean") return { fr: ["Non", "Oui"], ar: ["لا", "نعم"] }[lang][+value]!;
    if (Array.isArray(value)) return (value as string[]).map(option).join(", ");
    if (f.type === "teeth")
      return Object.entries(value as Record<string, string[]>)
        .map(([tooth, states]) => `${tooth} : ${states.map(option).join(", ")}`)
        .join(" ; ");
    if (f.type === "choice") return option(value as string);
    return f.unit ? `${String(value)} ${f.unit}` : String(value);
  };
  const sideName = { right: { fr: "droite", ar: "يمين" }, left: { fr: "gauche", ar: "يسار" } };
  return fieldsOf(form).flatMap((f) => {
    const value = answers[f.code];
    if (value === undefined) return [];
    const whole = (lang: "fr" | "ar"): string =>
      f.sides
        ? SIDES.filter((s) => (value as Answers)[s] !== undefined)
            .map((s) => `${sideName[s][lang]} : ${say(f, (value as Answers)[s], lang)}`)
            .join(" ; ")
        : say(f, value, lang);
    return [{ labelFr: f.fr, labelAr: f.ar, valueFr: whole("fr"), valueAr: whole("ar") }];
  });
}
