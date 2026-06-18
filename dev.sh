#!/bin/bash
# dev.sh — Start DocuAI in development mode
#
# Frontend: Vite dev server with HMR — edit frontend/src/** and the browser
#           updates instantly, no rebuild needed.
#
# Backend:  uvicorn --reload — edit backend/app/** and the server restarts
#           automatically, no rebuild needed.
#
# First run after cloning: run ./build.sh once to build backend + worker images.
# After that, use this script for all day-to-day development.
#
# Usage:
#   bash dev.sh          → start in dev mode
#   bash dev.sh stop     → stop all containers
#   bash dev.sh logs     → tail backend + frontend logs
#   bash dev.sh restart  → restart backend (picks up dependency changes)

set -e

COMPOSE="docker compose -f docker-compose.yml -f docker-compose.cpu.yml -f docker-compose.dev.yml"

case "${1:-}" in
  stop)
    echo "Stopping DocuAI dev stack..."
    $COMPOSE down
    exit 0
    ;;
  logs)
    $COMPOSE logs -f backend frontend
    exit 0
    ;;
  restart)
    echo "Restarting backend..."
    $COMPOSE restart backend
    exit 0
    ;;
esac

echo ""
echo "  DocuAI — Development Mode"
echo "  ─────────────────────────────────────────────────────"
echo "  Frontend : Vite HMR  — changes appear instantly"
echo "  Backend  : --reload  — changes restart automatically"
echo "  ─────────────────────────────────────────────────────"
echo ""

# Start infrastructure first (db, redis, ollama)
$COMPOSE up -d db redis

# Start backend + worker
$COMPOSE up -d backend worker

# Start Vite dev server + nginx
$COMPOSE up -d frontend nginx

echo ""
echo "  App:  http://localhost"
echo ""
echo "  Useful commands:"
echo "    bash dev.sh logs      → watch backend + frontend logs"
echo "    bash dev.sh stop      → stop everything"
echo "    bash dev.sh restart   → restart backend (e.g. after pip install)"
echo ""
