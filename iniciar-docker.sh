#!/usr/bin/env sh
set -eu

cd "$(dirname "$0")"

if [ "${1:-}" != "" ]; then
  DETECTED_HOST="$1"
elif command -v ip >/dev/null 2>&1; then
  DETECTED_HOST="$(ip route get 1.1.1.1 2>/dev/null | awk '{for (i=1; i<=NF; i++) if ($i=="src") {print $(i+1); exit}}' || true)"
else
  DETECTED_HOST=""
fi

if [ -z "${DETECTED_HOST:-}" ] && command -v hostname >/dev/null 2>&1; then
  DETECTED_HOST="$(hostname -I 2>/dev/null | awk '{print $1}' || true)"
fi

if [ -z "${DETECTED_HOST:-}" ]; then
  echo "No se pudo detectar la IP local automáticamente."
  echo "Ejecuta: ./iniciar-docker.sh IP-DE-TU-SERVIDOR"
  exit 1
fi

HTTPS_PORT="${HTTPS_PORT:-3443}"
HTTP_PORT="${HTTP_PORT:-3456}"

if [ -f .env ]; then
  if grep -q '^SERVER_HOST=' .env; then
    sed -i.bak "s/^SERVER_HOST=.*/SERVER_HOST=${DETECTED_HOST}/" .env && rm -f .env.bak
  else
    printf '\nSERVER_HOST=%s\n' "$DETECTED_HOST" >> .env
  fi
else
  cat > .env <<EOF
SERVER_HOST=${DETECTED_HOST}
HTTPS_PORT=${HTTPS_PORT}
HTTP_PORT=${HTTP_PORT}
MEDIA_PATH=./Ejemplo
EOF
fi

echo "Configurado SERVER_HOST=${DETECTED_HOST}"
docker compose up -d --build

echo ""
echo "1. Descarga e instala en Windows (solo una vez): http://${DETECTED_HOST}:${HTTP_PORT}/caddy-root.crt"
echo "2. Abre Renombra por HTTPS en Chrome o Edge:     https://${DETECTED_HOST}:${HTTPS_PORT}"
