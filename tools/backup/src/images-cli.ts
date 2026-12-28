import { listImages, restoreImages, saveImages, type Orthanc } from "./images.ts";

const need = (name: string): string => {
  const v = process.env[name];
  if (!v) throw new Error(`${name} est obligatoire`);
  return v;
};
const orthanc = (): Orthanc => ({
  url: need("ORTHANC_URL"),
  user: need("ORTHANC_USER"),
  password: need("ORTHANC_PASSWORD"),
});

const say = (text: string): void => void process.stdout.write(`${text}\n`);

const [action, dir, key, option, study] = process.argv.slice(2);
try {
  if (action === "sauver") {
    const mb = Number(process.env.BACKUP_PACK_MB || 1024);
    if (!(mb > 0)) throw new Error("BACKUP_PACK_MB : nombre positif attendu");
    const r = await saveImages({
      orthanc: orthanc(),
      dir: need("BACKUP_DIR"),
      encrypt: ["age", "-r", need("BACKUP_AGE_RECIPIENT")],
      stamp: new Date().toISOString().replace(/[-:]|\.\d+/g, ""),
      packBytes: mb * 1024 * 1024,
    });
    say(`Images : ${r.saved} ajoutées en ${r.packs} paquets, ${r.known} déjà sauvegardées.`);
  } else if (action === "restaurer" && dir && key && (!option || (option === "--etude" && study))) {
    const r = await restoreImages({
      orthanc: orthanc(),
      dir,
      decrypt: ["age", "-d", "-i", key],
      ...(study ? { study } : {}),
    });
    say(`Images : ${r.restored} restaurées, ${r.already} déjà présentes.`);
  } else if (action === "lister" && dir) {
    for (const l of listImages(dir)) say(`${l.instance} ${l.study} ${l.size} ${l.sha256}`);
  } else {
    throw new Error(
      "Usage : images.sh sauver | restaurer <dossier> <clé> [--etude <id>] | lister <dossier>",
    );
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
}
