# M3 real QEMU microVM container-worker acceptance

- generated: 2026-12-20T13:16:41.783Z
- result: **PASS**

| Check | Result |
|---|---|
| qemuRuntimeAvailable | PASS |
| missionCompleted | PASS |
| workerEnvelopeParsed | PASS |
| guestIsAlpineLinux | PASS |
| noNonLoopbackNetwork | PASS |
| evidenceRecorded | PASS |

- runtime: qemu-microvm / QEMU 11.2 + Alpine 3.25 minirootfs; dir=D:/dsh/cairnline-runtime/qemu-offline-bundle
- guest: Alpine 3.25.0 x86_64; nonLoopbackNics=0; rootMounts=1
- mission: completed, steps=1, attempts=1:settled, evidence=1

> This is a real QEMU microVM (stronger than process sandbox) with a bundled runtime directory, but it is not an OCI/Docker container and the runtime assets are provisioned separately from git (see scripts/provision-qemu-runtime). Provider/worker script is deterministic.
