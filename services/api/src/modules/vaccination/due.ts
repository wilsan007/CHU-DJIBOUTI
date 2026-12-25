import { addDays } from "../../common/time.ts";

export interface ScheduleRow {
  vaccineCode: string;
  doseNo: number;
  minAgeDays: number;
  maxAgeDays: number | null;
  minIntervalDays: number | null;
}
export interface GivenDose {
  vaccineCode: string;
  doseNo: number;
  givenOn: string;
}
export interface DueDose {
  vaccineCode: string;
  doseNo: number;
  /** Premier jour possible, d'après l'âge et l'intervalle du calendrier validé. */
  from: string;
  until: string | null;
  /** due : à faire ; upcoming : plus tard ; waiting : la dose précédente manque ; late : l'âge maximal est dépassé. */
  status: "due" | "upcoming" | "waiting" | "late";
}

/** Doses qui restent à faire selon le calendrier VALIDÉ. Fonction pure : aucune valeur médicale n'est écrite ici. */
export function dueDoses(
  schedule: readonly ScheduleRow[],
  given: readonly GivenDose[],
  birthDate: string,
  today: string,
): DueDose[] {
  const out: DueDose[] = [];
  const byKey = new Map(given.map((g) => [`${g.vaccineCode}/${g.doseNo}`, g]));
  for (const row of schedule) {
    if (byKey.has(`${row.vaccineCode}/${row.doseNo}`)) continue;
    const previous = byKey.get(`${row.vaccineCode}/${row.doseNo - 1}`);
    let from = addDays(birthDate, row.minAgeDays);
    if (previous && row.minIntervalDays) {
      const spaced = addDays(previous.givenOn, row.minIntervalDays);
      if (spaced > from) from = spaced;
    }
    const until = row.maxAgeDays === null ? null : addDays(birthDate, row.maxAgeDays);
    const status =
      until && until < today
        ? "late"
        : row.doseNo > 1 && !previous
          ? "waiting"
          : from <= today
            ? "due"
            : "upcoming";
    out.push({ vaccineCode: row.vaccineCode, doseNo: row.doseNo, from, until, status });
  }
  return out.sort(
    (a, b) => a.from.localeCompare(b.from) || a.vaccineCode.localeCompare(b.vaccineCode),
  );
}
