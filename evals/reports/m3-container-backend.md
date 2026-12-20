# Cairnline eval report — m3-container-backend

- version: 0.1.0
- fixtures: 4 (passed 4, failed 0)
- duration: 1 ms

| Fixture | Baseline | Cairnline | Result |
|---|---|---|---|
| container-probe-fallback — probeContainerRuntime selects first available candidate and reports version | no runtime capability detection | runtime=podman; version=podman version 5.2.0; checked=docker | PASS |
| container-probe-blocked — No runtime produces explicit blocked code/reason rather than silent in-place fallback | missing container runtime silently falls back to in-place | blocked=true; code=CONTAINER_RUNTIME_UNAVAILABLE; checked=docker:ENOENT,podman:ENOENT | PASS |
| container-backend-require-blocks — ContainerBackend.requireOrBlock throws structured blocked error carrying image/required status | blocked backend reports success or omits structured error | blocked=true; required=true; structuredThrow=true | PASS |
| container-backend-cache-and-throw — Available status is cached; a throwing probe runner becomes blocked with error code | probe errors escape or are not reported as structured blocked | runtime=docker; calls=1; throwBlocked=true; error=EACCES | PASS |
