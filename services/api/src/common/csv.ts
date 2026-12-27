/**
 * Lecteur CSV minimal : virgules, guillemets (avec guillemets doublés), fins de ligne \n ou \r\n,
 * BOM au début. Séparateur au choix : un tableur réglé en français écrit des points-virgules. Renvoie des lignes de cellules ; les lignes totalement vides sont ignorées.
 */
export function parseCsv(text: string, separator: "," | ";" = ","): string[][] {
  const input = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text; // BOM éventuel
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (quoted) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === separator) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && input[i + 1] === "\n") i += 1;
      row.push(cell);
      cell = "";
      if (row.some((c) => c.trim() !== "")) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== "")) rows.push(row);
  return rows;
}

/** Séparateur d'après la ligne d'en-tête (nos en-têtes ne contiennent ni virgule ni point-virgule). */
export const separatorOf = (text: string): "," | ";" =>
  (text.split(/[\r\n]/, 1)[0] ?? "").includes(";") ? ";" : ",";

/** Écrit une cellule CSV en la protégeant si besoin. */
export function csvCell(value: string | number): string {
  const s = String(value);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(rows: readonly (readonly (string | number)[])[]): string {
  return `${rows.map((r) => r.map(csvCell).join(",")).join("\n")}\n`;
}

/** Taille maximale d'un fichier d'import (la CIM-10 bilingue complète dépasse la limite ordinaire de 1 Mo). */
export const MAX_CSV_BYTES = 8 * 1024 * 1024;
