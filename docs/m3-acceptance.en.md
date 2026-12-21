> [中文](m3-acceptance.md) | English

# M3 Acceptance Report (`0.3.0-beta`)

Date: 2026-12-20

## Conclusion

M3 has delivered comprehensive acceptance for persistent workflows, parallel worktree isolation and merge queue, non-DSH workers (CLI/container), QEMU microVM container backend, real local small-model inference, conflict mission driving + HITL notification, dataDir generic instance lock, and restart-resume. ADR-0065–0067 complete QEMU runtime default isolation wiring/offline installer, same-machine clean-room offline install acceptance PASS 6/6 (fresh home/cache/temp, sanitized PATH without docker/qemu, real QEMU smoke), external API real HTTP loopback adapter acceptance PASS 5/5. Installation verification on an independent physically clean machine has not yet been performed; real external provider calls were completed during the M4 phase with DeepSeek chat and Bailian embedding.

## Main Acceptance Evidence

| Item | Evidence | Result |
|---|---|---|
| Parallel DAG driver | `tests/parallel-driver.test.js` | PASS |
| worktree + MergeQueue + lock | `tests/worktree-merge.test.js`, `merge-lock.test.js`, `merge-persistence.test.js`, `merge-escalation.test.js` | PASS |
| Parallel repair (deterministic in-process worker/evaluator) | `evals/reports/m3-parallel-repair.*` | PASS 10/10 |
| CLI worker / env allowlist | `tests/cli-adapter*.test.js` | PASS |
| QEMU microVM real container execution | `tests/qemu-container.test.js`, `evals/reports/m3-qemu-container.*` | Unit tests / real 6/6 PASS |
| Offline bundle / release zip | `evals/reports/m3-qemu-container-offline.*`, `m3-qemu-release*.{json,md}` | Build verification + extracted directory real QEMU 6/6 PASS |
| worktree snapshot round-trip | `evals/reports/m3-qemu-worktree.*` | PASS 4/4 |
| Container-based parallel repair (4 real microVM workers) | `evals/reports/m3-qemu-parallel-repair.*` | PASS 8/8 |
| Local small-model real CPU inference | `tests/local-model.test.js`, `evals/reports/m3-local-model.*` | Unit tests 3/3 / smoke 5/5 PASS |
| Conflict mission real driving + HITL notification | `tests/conflict-mission-drive.test.js`, `tests/dashboard-hitl.test.js` | PASS |
| dataDir instance lock/lease/fencing | `tests/instance-lock.test.js` | PASS 2/2 |
| M3 restart-resume comprehensive acceptance | `evals/reports/m3-restart-resume.*` | PASS 10/10 |

## Known Boundaries and Items Pending Verification

- **Pending verification**: Installation acceptance on an independent physically clean machine (fresh with no cache, no network, no QEMU/Alpine) has not yet been performed; real startup of the release zip from a freshly extracted directory on the same machine has been verified.
- QEMU microVM is a stronger isolation container than a process sandbox, but it is not an OCI/Docker image; the guest worker is still root (within a diskless, `-nic none`, 256MB isolated VM).
- Runtime assets (QEMU 11.2, Alpine 3.25, llama.cpp b13547, TinyStories-260K, multilingual-e5-small INT8 ONNX from M4 onward) are large and are provisioned to the runtime directory by script with SHA-256, not committed to git.
- In the M3 phase, the local small model is TinyStories-260K (real GGUF but not an instruction-following assistant); **M4 has upgraded the default neural embedding to multilingual-e5-small INT8 ONNX (ADR-0073)**. Real external providers passed smoke PASS 2/2 on 2026-12-21 via DeepSeek chat + Alibaba Cloud Bailian text-embedding-v3 (ADR-0074, credentials from environment variables only).
- Real completion/notification of a conflict mission does not automatically resolve escalation or resolve git merge conflicts on its behalf; escalation is still handled by a real resolver/manual dashboard.
- The generic instance lock requires all writes to go through plugin apply or explicit `acquireInstanceLock`; bare scripts/tests that open the store directly do not automatically acquire the lock; fencing tokens are not forcibly validated on every JSONL append.

| QEMU default isolation wiring + offline installer | `docs/adr/0065-qemu-runtime-install-wiring.md`, `tests/qemu-isolation-wiring.test.js` 2/2 | PASS |
| Clean-environment offline install acceptance | `evals/reports/m3-clean-room-install.*` | PASS 6/6 (same-machine clean-room) |
| External API adapter acceptance | `evals/reports/m3-external-api.*`, `evals/reports/m4-external-provider.*` | Local HTTP loopback PASS 5/5; real DeepSeek chat + Bailian embedding PASS 2/2 |

## Items Pending Verification and Runtime Environment

- Installation testing on a second physically clean machine has not yet been performed; same-machine clean-room has passed.
- Real external providers: passed smoke on 2026-12-21 via DeepSeek chat + Bailian embedding (ADR-0074); credentials are read only from environment variables and are not written to the repository/reports.
- QEMU runtime is installed to `$DSH_HOME/cairnline/runtime/qemu-container`, local model to `.../runtime/local-model`, M4 embedding to `.../runtime/embedding-model/e5-small`; assets are delivered externally via release zip/provisioning and are not committed to git.
