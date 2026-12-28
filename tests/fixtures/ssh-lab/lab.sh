#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
IMAGE="${SSH_LAB_IMAGE:-multilab-ssh-lab:24.04}"
CONTAINER="${SSH_LAB_CONTAINER:-multilab-ssh-lab}"
PORT="${SSH_LAB_PORT:-2222}"

usage() {
  cat <<EOF
Usage: $(basename "$0") <command>

Commands:
  start     Start the lab container, creating it (and image) if needed
  stop      Stop the lab container
  restart   Restart the lab container
  rebuild   Rebuild the image and recreate the container (clears remote home)
  status    Show container status and connection details
  logs      Show recent sshd logs

Environment overrides:
  SSH_LAB_IMAGE      Image tag (default: $IMAGE)
  SSH_LAB_CONTAINER  Container name (default: $CONTAINER)
  SSH_LAB_PORT       Loopback port on 127.0.0.1 (default: $PORT)
EOF
}

require_docker() {
  if ! command -v docker >/dev/null 2>&1; then
    echo "docker command not found. Enable Docker Desktop WSL integration or install Docker." >&2
    exit 1
  fi
  if ! docker info >/dev/null 2>&1; then
    echo "Docker daemon is not reachable. Start Docker Desktop first." >&2
    exit 1
  fi
}

container_exists() {
  docker container inspect "$CONTAINER" >/dev/null 2>&1
}

container_running() {
  container_exists && [ "$(docker inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null || true)" = "true" ]
}

image_exists() {
  docker image inspect "$IMAGE" >/dev/null 2>&1
}

build_image() {
  echo "Building $IMAGE ..."
  docker build -q -t "$IMAGE" "$DIR" >/dev/null
}

run_container() {
  docker run -d --name "$CONTAINER" -p "127.0.0.1:${PORT}:22" "$IMAGE" >/dev/null
  echo "Started $CONTAINER"
  print_connection
}

print_connection() {
  echo "SSH: lab@127.0.0.1:${PORT}"
  echo "Password: lab-local-only-2026"
}

cmd_start() {
  if container_exists; then
    if container_running; then
      echo "$CONTAINER is already running"
    else
      docker start "$CONTAINER" >/dev/null
      echo "Started $CONTAINER"
    fi
    print_connection
    return
  fi
  if ! image_exists; then
    build_image
  fi
  run_container
}

cmd_stop() {
  if ! container_exists; then
    echo "$CONTAINER does not exist"
    return
  fi
  if container_running; then
    docker stop "$CONTAINER" >/dev/null
    echo "Stopped $CONTAINER"
  else
    echo "$CONTAINER is already stopped"
  fi
}

cmd_restart() {
  cmd_stop
  cmd_start
}

cmd_rebuild() {
  build_image
  if container_exists; then
    docker rm -f "$CONTAINER" >/dev/null
  fi
  run_container
}

cmd_status() {
  if ! container_exists; then
    echo "$CONTAINER is not created"
    return 1
  fi
  docker ps -a --filter "name=^/${CONTAINER}$" --format 'table {{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}'
  print_connection
}

cmd_logs() {
  if ! container_exists; then
    echo "$CONTAINER is not created" >&2
    exit 1
  fi
  docker logs --tail 50 "$CONTAINER"
}

command_name="${1:-help}"
case "$command_name" in
  start)
    require_docker
    cmd_start
    ;;
  stop)
    require_docker
    cmd_stop
    ;;
  restart)
    require_docker
    cmd_restart
    ;;
  rebuild)
    require_docker
    cmd_rebuild
    ;;
  status)
    require_docker
    cmd_status
    ;;
  logs)
    require_docker
    cmd_logs
    ;;
  help|-h|--help)
    usage
    ;;
  *)
    echo "Unknown command: $command_name" >&2
    usage >&2
    exit 1
    ;;
esac
