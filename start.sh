#!/usr/bin/env bash
# Starts everything: Postgres + pgvector, the API and the web app.
set -euo pipefail
cd "$(dirname "$0")"

command -v docker >/dev/null || { echo "Docker is required: https://docs.docker.com/get-docker/"; exit 1; }
[ -f .env ] || cp .env.example .env

rand() { LC_ALL=C tr -dc 'A-Za-z0-9' </dev/urandom | head -c "$1"; }
fill() { # fill KEY with a random value if it is empty in .env
  if ! grep -qE "^$1=.+" .env; then
    if grep -qE "^$1=" .env; then sed -i.bak "s|^$1=.*|$1=$(rand "$2")|" .env && rm -f .env.bak
    else echo "$1=$(rand "$2")" >> .env; fi
  fi
}
fill JWT_SECRET 48
fill POSTGRES_PASSWORD 24
fill APP_DB_PASSWORD 24

ask_key() {
  if ! grep -qE "^$1=.+" .env; then
    read -r -s -p "$2: " value; echo
    [ -n "$value" ] || { echo "$1 is required."; exit 1; }
    if grep -qE "^$1=" .env; then sed -i.bak "s|^$1=.*|$1=$value|" .env && rm -f .env.bak
    else echo "$1=$value" >> .env; fi
  fi
}
ask_key ANTHROPIC_API_KEY "Anthropic API key (used for answers)"
ask_key OPENAI_API_KEY "OpenAI API key (used for embeddings)"
chmod 600 .env

echo "Starting DocLens at http://localhost:${WEB_PORT:-3000} ..."
exec docker compose up --build
