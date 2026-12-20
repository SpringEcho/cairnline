# Cairnline eval report — m2-workspace-gc

- version: 0.1.0
- fixtures: 4 (passed 4, failed 0)
- duration: 3272 ms

| Fixture | Baseline | Cairnline | Result |
|---|---|---|---|
| workspace-git-verify — verifyGitCommit resolves real commits and rejects unknown or option-like commitish values | workspaceCommit stored as an unverified string | head=a0a9552993…; valid=true; abbreviated=true; invalid=false; optionInjection=false | PASS |
| runtime-workspace-checkpoint — MissionRuntime rejects unresolvable workspaceCommit before submit, accepts real git commit, and leaves state unchanged on rejection | invalid workspace commit accepted as opaque string | invalidRejected=true; rejectedWithoutStateChange=true; validCommit=e02ddb00cf… accepted; final=completed | PASS |
| artifact-gc-age-dryrun — ArtifactStore gc expires old artifacts, supports dry-run without deleting, and persists stats | artifacts accumulate forever; no retention | stats=3/19B; dryRunRemoved=1 kept=true; agedRemoved=1 freed=3B remaining=16B | PASS |
| artifact-gc-quota-delete — ArtifactStore gc trims oldest artifacts to fit maxBytes; delete removes blob+meta and is idempotent | no byte quota or deletion path | quotaRemoved=2 remaining=5B/1; delete=true deleteAgain=false; finalCount=0 | PASS |
