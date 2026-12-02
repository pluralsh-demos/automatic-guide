# FIRE OPS

A dependency-free, browser-based 2D Kubernetes incident response game. Open `index.html` through a local static server, or use any static hosting provider.

Controls: `WASD` moves, `E` opens a nearby incident console, and `Esc` closes it. Investigate each incident with the correct `kubectl` command, then run its remediation before the timer reaches zero.

Pick a mode on the start screen:

- **Beginner** (learning mode): step-by-step hints in the console; a nudge appears after a few seconds and the exact command after ~10s (or after two wrong attempts). Fires burn twice as long and spread more slowly.
- **Advanced**: a nudge only after a wrong command or 20s; the exact command is never shown.

Common kubectl spellings are accepted (`-n`/`--namespace` anywhere, `deploy/x`, `po`, plurals).

## Container image

The supplied `Dockerfile` serves the game with unprivileged NGINX on port `8080`.

```sh
docker build -t fire-ops:local .
docker run --rm -p 8080:8080 fire-ops:local
```

Open http://localhost:8080.

## Kubernetes / Helm

Build and publish the image to a registry, then set its repository and tag when installing the chart:

```sh
helm upgrade --install fire-ops ./helm/fire-ops \
  --namespace fire-ops --create-namespace \
  --set image.repository=ghcr.io/YOUR_ORG/fire-ops \
  --set image.tag=YOUR_TAG
```

The chart deploys two replicas by default, with non-root, read-only filesystem settings, resource limits, health probes, and a `ClusterIP` Service. To publish the game through an installed ingress controller, enable ingress and provide a host:

```sh
helm upgrade --install fire-ops ./helm/fire-ops \
  --namespace fire-ops --create-namespace \
  --set image.repository=ghcr.io/YOUR_ORG/fire-ops \
  --set image.tag=YOUR_TAG \
  --set ingress.enabled=true \
  --set ingress.hosts[0].host=fire-ops.example.com
```
