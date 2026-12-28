/**
 * Archive tar (ustar) écrite et lue fichier par fichier, en mémoire seulement : aucune image de patient n'est posée en clair sur le disque.
 * Le format reste standard : `age -d … | tar -t` liste un paquet sans ce programme.
 */
const BLOCK = 512;
const padding = (size: number): number => (BLOCK - (size % BLOCK)) % BLOCK;
/** Limite du champ « taille » d'ustar (onze chiffres en base 8) : 8 Gio, bien plus qu'une image. */
const MAX_SIZE = 8 ** 11 - 1;

export function tarEntry(name: string, data: Buffer): Buffer {
  if (Buffer.byteLength(name) > 100) throw new Error(`Nom trop long pour une archive : ${name}`);
  if (data.length > MAX_SIZE) throw new Error(`Fichier trop gros pour une archive : ${name}`);
  const h = Buffer.alloc(BLOCK);
  const octal = (value: number, at: number, width: number): void => {
    h.write(value.toString(8).padStart(width - 1, "0"), at, "ascii");
  };
  h.write(name, 0);
  octal(0o600, 100, 8);
  octal(0, 108, 8);
  octal(0, 116, 8);
  octal(data.length, 124, 12);
  octal(0, 136, 12);
  h.write("        ", 148, "ascii");
  h.write("0", 156, "ascii");
  h.write("ustar\0" + "00", 257, "ascii");
  const sum = h.reduce((a, b) => a + b, 0);
  h.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "ascii");
  return Buffer.concat([h, data, Buffer.alloc(padding(data.length))]);
}
export const TAR_END = Buffer.alloc(2 * BLOCK);

export async function* readTar(
  source: AsyncIterable<Buffer>,
): AsyncGenerator<{ name: string; data: Buffer }> {
  let chunks: Buffer[] = [];
  let held = 0;
  const it = source[Symbol.asyncIterator]();
  const take = async (size: number): Promise<Buffer> => {
    while (held < size) {
      const next = await it.next();
      if (next.done) throw new Error("Archive incomplète");
      chunks.push(next.value);
      held += next.value.length;
    }
    const all = Buffer.concat(chunks);
    chunks = [all.subarray(size)];
    held -= size;
    return all.subarray(0, size);
  };
  for (;;) {
    const h = await take(BLOCK);
    if (h.every((b) => b === 0)) break;
    const sum = h.reduce((a, b, i) => a + (i >= 148 && i < 156 ? 32 : b), 0);
    const text = (at: number, width: number): string => {
      const field = h.subarray(at, at + width).toString("utf8");
      return (field.split("\0")[0] ?? "").trim();
    };
    if (parseInt(text(148, 8), 8) !== sum) throw new Error("Archive illisible");
    const size = parseInt(text(124, 12), 8);
    const body = await take(size + padding(size));
    yield { name: text(0, 100), data: Buffer.from(body.subarray(0, size)) };
  }
  // Lu jusqu'au bout : le déchiffrement contrôle son dernier bloc avant de rendre la main.
  while (!(await it.next()).done);
}
