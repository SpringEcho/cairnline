# M2 real DSH host strong-kill recovery smoke

- generated: 2026-12-20T06:09:34.173Z
- DSH 0.3.0-rc.2; Node v26.15.0; profile: m2-recovery; provider: loopback scripted Messages server (deterministic, not real API)
- mission: recovery-demo; task: recover-step; result: **PASS**

| Check | Result |
|---|---|
| host1Killed | PASS |
| preRestartActive | PASS |
| host2Completed | PASS |
| orphanRecovered | PASS |
| secondEpochClaimed | PASS |
| missionCompleted | PASS |
| taskDone | PASS |
| evaluationPassedWithEvidence | PASS |
| realWorkflowCalls | PASS |

- host1 pid 27284 killed: exit=null signal=SIGKILL
- pre-restart: 6 mission events; saw attempt.started, no mission.completed
- host2 exit=0; mission events=13; mission.completed=true; task.pass=true; evaluation=pass evidenceCount=1
- epochs claimed: 1:worker-session-1:mock-worker-1, 2:worker-session-2:mock-worker-2; orphaned reason=lease-expired
- completedTasks=1; passWithEvidence=1; passWithoutEvidence=0; falseCompletionRate=0

> Uses a real DSH headless process loading the local Cairnline bundle and real DSH tool execution; the LLM is a deterministic loopback Messages server, not a live provider. It proves real host process strong-kill recovery: the restarted plugin auto-recovers the expired orphan before any workflow tool call; not provider/model quality or DSH CompactionEngine/Web-slot wiring.
