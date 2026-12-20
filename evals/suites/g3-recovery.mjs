// SPDX-License-Identifier: MIT
// G3 residual metric: crash-consistency recovery fixtures (deterministic).
// Simulates a process death after budget reservations/settlements by dropping
// the in-memory ledger and rebuilding it from the append-only JSONL log.
// Scope: ledger/session/mission reservation recovery, not a full task engine.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BudgetLedger } from '../../src/budget/ledger.js'
import { JsonlLog } from '../../src/core/jsonl-log.js'
import { openMissionAccount, openSessionUnderMission } from '../../src/budget/mission.js'

function tempLog() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairnline-g3-recovery-'))
  return { dir, file: path.join(dir, 'events.jsonl') }
}

export default {
  name: 'g3-recovery',
  version: '0.1.0',
  fixtures: [
    {
      id: 'g3-recovery-orphan-reservation',
      title: 'Crash after budget.reserved: orphan reservation survives restart and can be released',
      async run() {
        const { dir, file } = tempLog()
        try {
          const ledger = new BudgetLedger({ log: new JsonlLog(file), defaultLimits: { tokensIn: 1000 } })
          ledger.openAccount('session:crash-1', { limits: { tokensIn: 100 } })
          const reserved = ledger.reserve('session:crash-1', { tokensIn: 60 })
          // Simulated abrupt process death: in-memory ledger is discarded.
          const reopened = new BudgetLedger({ log: new JsonlLog(file) })
          const afterRestart = reopened.status('session:crash-1')
          const blockedBeforeRelease = reopened.reserve('session:crash-1', { tokensIn: 50 })
          const released = reopened.release(reserved.reservationId, 'crash recovery: orphan reservation released')
          const afterRelease = reopened.status('session:crash-1')
          const retry = reopened.reserve('session:crash-1', { tokensIn: 60 })
          const pass = reserved.ok && afterRestart.reserved.tokensIn === 60 && afterRestart.settled.tokensIn === 0
            && blockedBeforeRelease.ok === false && blockedBeforeRelease.scopeAccountId === 'session:crash-1'
            && released.ok && afterRelease.reserved.tokensIn === 0 && retry.ok
          return {
            pass,
            baseline: 'crash after reserve would leak 60 tokens of in-memory reserved budget',
            cairnline: `restart restored reserved=${afterRestart.reserved.tokensIn}; pre-release reserve ${blockedBeforeRelease.ok ? 'allowed' : 'denied'}; after release reserved=${afterRelease.reserved.tokensIn}; retry ${retry.ok ? 'ok' : 'denied'}`,
          }
        } finally { fs.rmSync(dir, { recursive: true, force: true }) }
      },
    },
    {
      id: 'g3-recovery-settled-usage',
      title: 'Crash after budget.settled: actual usage survives restart without double count',
      async run() {
        const { dir, file } = tempLog()
        try {
          const ledger = new BudgetLedger({ log: new JsonlLog(file), defaultLimits: { tokensIn: 1000, tokensOut: 500 } })
          ledger.openAccount('session:crash-2', { limits: { tokensIn: 1000, tokensOut: 500 } })
          const reserved = ledger.reserve('session:crash-2', { tokensIn: 100, tokensOut: 40 })
          ledger.settle(reserved.reservationId, { tokensIn: 80, tokensOut: 25 })
          const reopened = new BudgetLedger({ log: new JsonlLog(file) })
          const status = reopened.status('session:crash-2')
          const replay = new BudgetLedger({ log: new JsonlLog(file) })
          const second = replay.status('session:crash-2')
          const pass = status.settled.tokensIn === 80 && status.settled.tokensOut === 25 && status.reserved.tokensIn === 0
            && status.reserved.tokensOut === 0 && second.settled.tokensIn === 80 && second.settled.tokensOut === 25
          return {
            pass,
            baseline: 'in-memory settled usage would be lost on crash',
            cairnline: `reopened settled tokensIn/tokensOut=${status.settled.tokensIn}/${status.settled.tokensOut}; reserved=${status.reserved.tokensIn}/${status.reserved.tokensOut}; second replay=${second.settled.tokensIn}/${second.settled.tokensOut}`,
          }
        } finally { fs.rmSync(dir, { recursive: true, force: true }) }
      },
    },
    {
      id: 'g3-recovery-mission-aux-orphans',
      title: 'Crash with mission/session/aux orphan reservations: rollup restored and mission cap re-enforced',
      async run() {
        const { dir, file } = tempLog()
        try {
          const ledger = new BudgetLedger({ log: new JsonlLog(file), defaultLimits: { tokensIn: 2000 } })
          const mission = openMissionAccount(ledger, 'm-crash', { limits: { tokensIn: 150 } })
          const session = openSessionUnderMission(ledger, 'm-crash', 'sess-crash', { limits: { tokensIn: 2000 } })
          ledger.openAccount('session:sess-crash:aux', { kind: 'auxiliary', parentId: session, limits: { tokensIn: 2000 } })
          const mainReservation = ledger.reserve(session, { tokensIn: 80 })
          const auxReservation = ledger.reserve('session:sess-crash:aux', { tokensIn: 50 })
          const reopened = new BudgetLedger({ log: new JsonlLog(file) })
          const afterRestart = reopened.status(mission)
          const blocked = reopened.reserve('session:sess-crash:aux', { tokensIn: 30 })
          const releasedMain = reopened.release(mainReservation.reservationId, 'crash recovery: release main orphan')
          const releasedAux = reopened.release(auxReservation.reservationId, 'crash recovery: release aux orphan')
          const afterRelease = reopened.status(mission)
          const retry = reopened.reserve('session:sess-crash:aux', { tokensIn: 30 })
          const pass = mainReservation.ok && auxReservation.ok && afterRestart.reserved.tokensIn === 130
            && blocked.ok === false && blocked.scopeAccountId === mission && releasedMain.ok && releasedAux.ok
            && afterRelease.reserved.tokensIn === 0 && retry.ok
          return {
            pass,
            baseline: 'mission rollup and orphan reservations lost or not re-enforced after crash',
            cairnline: `restart mission reserved=${afterRestart.reserved.tokensIn}; pre-release reserve ${blocked.ok ? 'allowed' : 'denied at ' + blocked.scopeAccountId}; after release reserved=${afterRelease.reserved.tokensIn}; retry ${retry.ok ? 'ok' : 'denied'}`,
          }
        } finally { fs.rmSync(dir, { recursive: true, force: true }) }
      },
    },
  ],
}
