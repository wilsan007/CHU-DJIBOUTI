#!/usr/bin/env bash
# Installe Keycloak (archive officielle, empreinte contrôlée) dans le dossier donné s'il n'y est pas déjà, et écrit son chemin.
# Usage : KEYCLOAK_HOME="$(tools/dev-stack/keycloak.sh [dossier])"
set -euo pipefail
# Changer de version : changer aussi l'empreinte (affichée par GitHub à côté de l'archive).
VERSION="26.8.1"
SHA256="4e2740b181faa2ea623a1c2ecf00855935311e546046e2f857615a47ed24cbe8"
DIR="${1:-$HOME}"
TARGET="$DIR/keycloak-$VERSION"
if [ ! -x "$TARGET/bin/kc.sh" ]; then
  mkdir -p "$DIR"
  WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
  URL="${KC_URL_ARCHIVE:-https://github.com/keycloak/keycloak/releases/download/$VERSION/keycloak-$VERSION.tar.gz}"
  echo "Téléchargement de Keycloak $VERSION…" >&2
  curl -fsSL --retry 3 -o "$WORK/kc.tar.gz" "$URL"
  actual="$( (sha256sum "$WORK/kc.tar.gz" 2>/dev/null || shasum -a 256 "$WORK/kc.tar.gz") | cut -c1-64)"
  [ "$actual" = "$SHA256" ] || { echo "Empreinte de l'archive Keycloak inattendue ($actual) : rien n'est installé." >&2; exit 1; }
  tar -xzf "$WORK/kc.tar.gz" -C "$DIR"
fi
echo "$TARGET"
