import { useEffect, useState, type ReactNode } from "react";
import { api, untilLoaded } from "./api.ts";
import { label, t } from "./i18n.ts";

interface Department {
  code: string;
  nameFr: string;
  nameAr: string;
  active: boolean;
}
interface Act {
  departmentCode: string;
  category: string;
}

/** Laboratoire, imagerie et pharmacie traitent leurs prestations eux-mêmes (même règle que l'API). */
const SPECIALIST = ["LAB", "IMG", "PHARM"];

const saved = (only: string): string | null => {
  try {
    return localStorage.getItem(`department.${only}`);
  } catch {
    return null;
  }
};

/**
 * Service où travaille la personne sur ce poste. Le choix est retenu par le navigateur (ce n'est pas une donnée de santé).
 * `consultation` : seulement les services qui ont un acte de consultation, donc une file d'attente.
 * `tickets` : les services dont le personnel infirmier réalise les prestations.
 */
export function useDepartment(only: "consultation" | "tickets", fallback: string) {
  const [list, setList] = useState<Department[]>([]);
  const [code, setCode] = useState(() => saved(only) ?? fallback);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    return untilLoaded(
      () =>
        Promise.all([
          api<Department[]>("/api/catalog/departments"),
          only === "consultation" ? api<Act[]>("/api/catalog/acts") : Promise.resolve([]),
        ]).then(([departments, acts]) => {
          const withQueue = new Set(
            acts.filter((a) => a.category === "consultation").map((a) => a.departmentCode),
          );
          const usable = departments.filter(
            (d) =>
              d.active &&
              (only === "tickets" ? !SPECIALIST.includes(d.code) : withQueue.has(d.code)),
          );
          setList(usable);
          // Service retenu mais désactivé depuis, ou sans file : retour au service par défaut.
          setCode((c) => (usable.some((d) => d.code === c) ? c : (usable[0]?.code ?? fallback)));
        }),
      setError,
    );
  }, [only, fallback]);
  const choose = (next: string): void => {
    setCode(next);
    try {
      localStorage.setItem(`department.${only}`, next);
    } catch {
      // sans importance
    }
  };
  return { list, code, choose, error };
}

export function DepartmentPicker({
  value,
  list,
  onChange,
}: {
  value: string;
  list: Department[];
  onChange: (code: string) => void;
}): ReactNode {
  return (
    <label className="inline">
      {t("department.mine")}
      <select value={value} onChange={(e) => onChange(e.target.value)} data-department>
        {list.length === 0 && <option value={value}>{value}</option>}
        {list.map((d) => (
          <option key={d.code} value={d.code}>
            {label(d.nameFr, d.nameAr)}
          </option>
        ))}
      </select>
    </label>
  );
}
