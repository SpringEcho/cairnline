// SPDX-License-Identifier: MIT
// M2 regression fixtures (deterministic, offline):
//  - replay the 2026-12-20 incident profile (7 x 470k main + 9 x 165k aux) and
//    prove it no longer locks out under M1.1 defaults/rollup;
//  - prove auxiliary child sub-limit and parent total cap both hold;
//  - prove the parent total cannot be bypassed by alternating main/aux spend.

import { BudgetLedger } from '../../src/budget/ledger.js'
import { normalizeConfig } from '../../src/config.js'

function openPair(config) {
  const ledger = new BudgetLedger({ defaultLimits: config.budget.defaultLimit })
  ledger.openAccount('session:s', { limits: config.budget.defaultLimit })
  ledger.openAccount('session:s:aux', { limits: config.budget.auxiliaryLimit, parentId: 'session:s' })
  return ledger
}

function spend(ledger, accountId, tokensIn) {
  const reservation = ledger.reserve(accountId, { tokensIn })
  if (!reservation.ok) return { ok: false, denied: reservation }
  ledger.settle(reservation.reservationId, { tokensIn })
  return { ok: true }
}

export default {
  name: 'm2-gates',
  version: '0.2.0-pre',
  fixtures: [
    {
      id: 'g1-incident-replay-no-lockout',
      title: 'Incident traffic shape (7x470k main + 9x165k aux) fits M1.1 defaults and rolls up',
      async run() {
        const config = normalizeConfig({})
        const ledger = openPair(config)
        let failures = 0
        for (let i = 0; i < 7; i++) if (!spend(ledger, 'session:s', 470_000).ok) failures++
        for (let i = 0; i < 9; i++) if (!spend(ledger, 'session:s:aux', 165_000).ok) failures++
        const status = ledger.status('session:s')
        const expectedTotal = 7 * 470_000 + 9 * 165_000 // 4,775,000
        const auxStatus = ledger.status('session:s:aux')
        const pass = failures === 0 && status.settled.tokensIn === expectedTotal && status.ownSettled.tokensIn === 7 * 470_000 && auxStatus.settled.tokensIn === 9 * 165_000 && status.remaining.tokensIn === config.budget.defaultLimit.tokensIn - expectedTotal
        return {
          pass,
          baseline: 'M1.0: 5M main pool + same-pool auto-review; 16 calls used 4.87M and step 8 was denied',
          cairnline: `0 failures; total ${status.settled.tokensIn}; own ${status.ownSettled.tokensIn}; aux ${auxStatus.settled.tokensIn}; remaining ${status.remaining.tokensIn}`,
        }
      },
    },
    {
      id: 'g2-aux-sublimit',
      title: 'Auxiliary child sub-limit defaults to 20% of the session envelope',
      async run() {
        const config = normalizeConfig({})
        const ledger = openPair(config)
        const ok = spend(ledger, 'session:s:aux', 19_000_000).ok
        const over = ledger.reserve('session:s:aux', { tokensIn: 1_500_000 })
        const pass = ok && !over.ok && over.scopeAccountId === 'session:s:aux' && config.budget.auxiliaryLimit.tokensIn === 20_000_000
        return {
          pass,
          baseline: 'old repair: aux account had its own independent 100M envelope',
          cairnline: `aux limit ${config.budget.auxiliaryLimit.tokensIn}; second reserve ${over.ok ? 'ok' : 'denied at ' + over.scopeAccountId}`,
        }
      },
    },
    {
      id: 'g3-parent-total-cap',
      title: 'Parent total cap covers main + aux and cannot be bypassed by alternating accounts',
      async run() {
        // Lift the aux sub-limit so only the parent total can stop the alternation.
        const config = normalizeConfig({ budget: { auxiliaryLimit: { tokensIn: 100_000_000 } } })
        const ledger = openPair(config)
        let accepted = 0
        let denied = null
        // Alternate 4M main / 4M aux reservations (settled immediately) until a denial.
        for (let i = 0; i < 40; i++) {
          const accountId = i % 2 === 0 ? 'session:s' : 'session:s:aux'
          const result = spend(ledger, accountId, 4_000_000)
          if (!result.ok) { denied = result.denied; break }
          accepted++
        }
        const status = ledger.status('session:s')
        // 25 x 4M = 100M reaches the cap exactly; the 26th must be denied on the parent.
        const pass = accepted === 25 && denied && denied.scopeAccountId === 'session:s' && status.settled.tokensIn === 100_000_000 && status.hardExceeded === true
        return {
          pass,
          baseline: 'without rollup: 50 x 4M across main+aux would be accepted (200M)',
          cairnline: `${accepted} accepted (${status.settled.tokensIn}); next denied on ${denied?.scopeAccountId ?? 'none'} (${denied?.bucket ?? '-'}); own ${status.ownSettled.tokensIn}, aux ${ledger.status('session:s:aux').settled.tokensIn}`,
        }
      },
    },
    {
      id: 'g4-manual-recovery-audited',
      title: 'Raising the parent limit is an explicit audited event and unlocks a new reservation',
      async run() {
        const config = normalizeConfig({})
        const ledger = openPair(config)
        spend(ledger, 'session:s', 100_000_000)
        const blocked = ledger.reserve('session:s', { tokensIn: 1 })
        ledger.setLimits('session:s', { ...config.budget.defaultLimit, tokensIn: 200_000_000 }, { actor: 'operator', reason: 'gate fixture' })
        const after = ledger.reserve('session:s', { tokensIn: 1 })
        const pass = !blocked.ok && after.ok && ledger.status('session:s').limits.tokensIn === 200_000_000
        return {
          pass,
          baseline: 'M1.0: account limit frozen at first open; no audited recovery path',
          cairnline: `denied=${!blocked.ok}; after limit_changed reservation ok=${after.ok}`,
        }
      },
    },
  ],
}
