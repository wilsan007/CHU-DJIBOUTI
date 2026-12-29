.PHONY: help install check lint format typecheck test couverture essais seed check-repo migrate api up down smoke backup backup-test restore

help: ## Liste les commandes disponibles
	@grep -E '^[a-z-]+:.*##' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  make %-12s %s\n", $$1, $$2}'

install: ## Installe les dépendances
	pnpm install --frozen-lockfile

check: ## Lance tous les contrôles (style, types, tests, dépôt)
	pnpm run check

lint: ## Analyse du code
	pnpm run lint

format: ## Reformate le code
	pnpm run format

typecheck: ## Vérifie les types
	pnpm run typecheck

test: ## Lance les tests
	pnpm run test

couverture: ## Mesure la couverture (KEYCLOAK_HOME fourni : navigateur compris ; voir docs/tests/couverture.md)
	rm -rf coverage/raw
	@test -z "$(KEYCLOAK_HOME)" || COVERAGE_DIR=coverage/raw tools/dev-stack/essais.sh
	pnpm run coverage

essais: ## Rejoue les parcours dans un vrai navigateur (KEYCLOAK_HOME et GROUPE=soins, par exemple)
	tools/dev-stack/essais.sh $(GROUPE)

check-repo: ## Vérifie le dépôt : aucun secret, .env.example à jour, aucun lien mort
	pnpm run check:repo

seed: ## Génère les données fictives dans tools/seed/out
	pnpm run seed

migrate: ## Applique les migrations (DATABASE_MIGRATOR_URL obligatoire)
	pnpm --filter @chu/api migrate

api: ## Démarre le noyau applicatif (voir services/api/README.md)
	pnpm --filter @chu/api start

up: ## Démarre la pile locale (Docker et KEYCLOAK_HOME requis)
	tools/dev-stack/stack.sh start

down: ## Arrête la pile locale ; sa base de données fictives est effacée
	tools/dev-stack/stack.sh stop

smoke: ## Vérifie que l'API répond et joint sa base (API_URL, défaut http://localhost:3100)
	@curl -fsS --max-time 10 "$${API_URL:-http://localhost:3100}/health" && echo

backup: ## Sauvegarde chiffrée de la seule base (variables BACKUP_* : voir infra/backup/README.md)
	tools/backup/backup.sh

backup-test: ## Essaie sauvegarde et restauration complètes sur des serveurs jetables (KEYCLOAK_HOME et Docker requis)
	tools/backup/full-test.sh

restore: ## Restaure dans une base VIDE : make restore FILE=… KEY=… (RESTORE_DB_URL)
	@test -n "$(FILE)" && test -n "$(KEY)" || { echo "Usage : make restore FILE=sauvegarde.dump.age KEY=cle-privee.txt" >&2; exit 1; }
	tools/backup/restore.sh "$(FILE)" "$(KEY)"
