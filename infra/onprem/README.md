# Serveur du CHU : sauvegarde automatique

Ce dossier contient les minuteries `systemd` et le modèle de réglages. Le fonctionnement et la restauration sont dans
[`infra/backup/README.md`](../backup/README.md). Le logiciel est supposé installé dans `/opt/chu`.

## Installation (une fois, par la DSI)

1. Installez `age`, `rsync`, le client PostgreSQL 16 et Node.js 22.18 ou plus récent.
2. Créez le compte et les dossiers :

   ```bash
   sudo useradd --system --create-home --home-dir /var/lib/chu-sauvegarde --shell /usr/sbin/nologin chu-sauvegarde
   sudo install -d -m 0700 -o chu-sauvegarde -g chu-sauvegarde /var/backups/chu
   sudo install -m 0640 -o root -g chu-sauvegarde infra/onprem/sauvegarde.env.example /etc/chu/sauvegarde.env
   ```

3. Dans PostgreSQL, créez un compte qui **lit** tout et n'écrit que la note de réussite :

   ```sql
   create role chu_sauvegarde login in role pg_read_all_data;
   \password chu_sauvegarde
   -- dans la base chu, quand la table de la supervision existe (P8-01) :
   grant usage on schema ops to chu_sauvegarde;
   grant insert on ops.backups to chu_sauvegarde;
   ```

   Mettez son mot de passe dans `/var/lib/chu-sauvegarde/.pgpass` (droits `0600`) : `127.0.0.1:5432:*:chu_sauvegarde:<mot de passe>`.

4. Donnez à ce compte la lecture des fichiers de `BACKUP_CONFIG_PATHS`, par exemple `sudo setfacl -R -m u:chu-sauvegarde:rX /etc/chu /etc/nginx`.
5. Remplissez `/etc/chu/sauvegarde.env`. Une partie laissée vide fait **échouer** la nuit, sauf si vous l'écrivez dans `BACKUP_SKIP`.
6. Préparez la destination hors site : disque monté sur `/mnt/chu-hors-site`, ou autre machine avec une clé SSH réservée à cet usage. Créez-y le
   témoin : `touch <destination>/.chu-hors-site`. Pour une autre machine, connectez-vous une première fois à la main avec le compte `chu-sauvegarde`
   pour enregistrer son empreinte.
7. Activez les minuteries :

   ```bash
   sudo cp infra/onprem/systemd/chu-sauvegarde* /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo systemctl enable --now chu-sauvegarde.timer chu-sauvegarde-controle.timer
   sudo systemctl start chu-sauvegarde.service
   ```

8. Contrôlez : `journalctl -u chu-sauvegarde` finit par « Sauvegarde complète. »

## Tous les jours

- `cat /var/backups/chu/dernier-bilan.txt` : une ligne par partie, « réussi » ou « ÉCHEC ».
- `systemctl --failed` : une sauvegarde en échec y apparaît. L'alerte automatique vient de la supervision (P8-01).

| Message                                       | Quoi faire                                                                          |
| --------------------------------------------- | ----------------------------------------------------------------------------------- |
| Destination hors site absente ou non préparée | Rebranchez ou remontez le disque. Ne créez **pas** le témoin sur un dossier vide.   |
| Copie hors site abîmée                        | Contrôlez le disque ; les fichiers sont recopiés la nuit suivante.                  |
| Orthanc répond 401                            | Corrigez `ORTHANC_USER` et `ORTHANC_PASSWORD`.                                      |
| Clé privée age trouvée                        | Retirez-la de ce serveur, puis changez de clé : elle a pu être lue.                 |
| Une sauvegarde est déjà en cours              | Normal pendant la première nuit d'images. Sinon, regardez ce que fait ce processus. |
