#!/usr/bin/env bash
# Container entrypoint for platforms that run services from this one image (Railway).
# docker-compose doesn't use this: it runs each service's command directly.
#
#   APP_SERVICE=api|worker|web   one process per container
#   APP_SERVICE=all              api + worker + web as separate processes in one container
#                                (cheaper demo hosting; same code and architecture)
set -euo pipefail

migrate_and_seed() {
  # Both idempotent; only one container runs them, so they never race.
  pnpm --filter @lomi/db migrate:deploy
  pnpm --filter @lomi/db seed
}

case "${APP_SERVICE:-}" in
  api)
    migrate_and_seed
    exec pnpm --filter @lomi/api start ;;
  worker) exec pnpm --filter @lomi/worker start ;;
  web)    exec pnpm --filter @lomi/web start ;;
  all)
    migrate_and_seed
    # web gets the platform's public $PORT; the api stays on localhost:4000 behind web's /api proxy.
    PORT=4000 pnpm --filter @lomi/api start &
    pnpm --filter @lomi/worker start &
    API_URL=http://localhost:4000 pnpm --filter @lomi/web start &
    # If any process exits, stop the others and exit non-zero so the platform restarts the container.
    trap 'kill 0' EXIT
    wait -n
    echo "a process exited; restarting container" >&2
    exit 1 ;;
  *) echo "Set APP_SERVICE to api, worker, web or all" >&2; exit 1 ;;
esac
