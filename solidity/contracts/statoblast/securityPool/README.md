# Reviewing a security pool settlement

Start at [Settlement](settlement/SecurityPoolSettlement.sol) for token transfers and [SecurityPoolCollateralLedger](settlement/SecurityPoolCollateralLedger.sol) for the corresponding liability. The ledger's `settlementAuthority()` binding is the settlement clone. Only this clone writes to the ledger. Each universe has a separate `UniverseCollateralState` record in that ledger. Read `collateralStateIds(universeId)` on settlement to find its `collateralStateId`. The clone’s `securityPool()` binding points to the pool root.

## Trace a purchase

The pool locks purchases, checks that settlement is idle, prepares the branch and admits the question. Settlement looks up the registered ledger’s universe and question. It checkpoints income at the old weights, collects cash and fees, reserves capacity, records the mint and refreshes the stream. The [policy](settlement/SecurityPoolSettlementPolicy.sol) supplies read-only calculations. Only settlement can reserve demand. Delivery comes last so a receiver sees the final question snapshot and funded fees.

## Trace a redemption

For a partial [complete-set](../../../../docs/reference/glossary.html#complete-set) redemption, the question ledger calls settlement three times. Brackets mark the custody lock. The operation lock covers the middle call through demand synchronization. The [transaction trace test](../../../ts/tests/statoblast/securityPoolSettlementSnapshot.test.ts) checks this order against the deployed contracts.

```text
QuestionLedger.redeemCompleteSet
├─ Settlement.checkpointQuestionSettlement(Checkpoint)
│  ├─ [Collateral ledger accrues → settlement records debt]
│  ├─ Capital.checkpointFromSettlement → credit old weights → release demand
│  └─ [Reserve if mature] → sync demand
├─ ShareToken.burnCompleteSets
├─ Settlement.redeemQuestionSettlement
│  ├─ [Collateral ledger redeems → settlement snapshots → collateral transfer]
│  └─ Capital credits remaining fees → synchronizes demand
└─ Settlement.checkpointQuestionSettlement(Refresh)
   └─ [Accrue] → credit capital → [refresh stream or finalize] → sync demand
```

1. Capital checkpoints the **old** underwriting weights, which determine how outstanding [commitments](../../../../docs/reference/glossary.html#underwriting-commitment) share fee income. Settlement’s `_checkpointCollateralState` collects fee escrow into the [universe](../../../../docs/reference/glossary.html#universe)’s deferred debt under the custody lock. After unlocking, settlement passes the result to capital. Capital credits fees before reducing demand. A sealed collateral state returns an inactive result and leaves demand alone.
2. The first call reserves a mature claim. A fully funded universe gives it its own reserve at par; an underfunded one adds it to a shared repairable reserve at the current rate. Both redemption paths then burn shares without a receiver hook. The winning-outcome lookup is read-only. This lets settlement reuse the pre-burn checkpoint until payment.
3. Under the custody lock, `_redeem` calls the collateral ledger, records a snapshot and sends collateral. The collateral ledger charges any remaining eligible interval, identifies the paying basket below and reduces the question's supply, principal and rate. A failed transfer reverts the entire transaction, including the original burn.
4. Outside the custody lock, settlement credits any fees from this step and synchronizes demand even if the credit is zero. The ledger receives the remaining supply and question cash.
5. The ledger checks the minimum payout before the last call refreshes fees on the remaining shares. Forked universes and scheduled questions skip stream replacement. A failed minimum check also rolls back the payment and burn.

| Claim at redemption | Paying basket | What to check |
| --- | --- | --- |
| Live | Active backing | Deduct earned fees before pricing the burn. |
| Mature, fully funded | New reserve | Price the entire question first, then price the burn against the rounded reserve. |
| Mature, underfunded and unsealed | Shared repairable reserve | Join the reserve at the impaired rate, then price the burn against the joined basket. Unburned shares remain eligible for repair. |
| Frozen here | Existing reserve | Use its remaining cash and weight. A bulk reserve can cover several questions. |
| Frozen in an ancestor | Ancestor only | Child quotes return zero and child execution reverts. |
| Active in a sealed source | Child only | The source's historical quote can still show value. Execution there reverts. |

Use `redemptionValueAtCheckpoint` for the last checkpoint. For execution, `previewRedemptionNow` on **settlement** selects the eligible fee cutoff. It calls the collateral ledger's `previewRedemptionWithFeeCutoff`, which uses current pool time for maturity even when fees stopped earlier. Pass the same pool time for both arguments when fees run through redemption.

## Trace a repair

A child collateral state is created in the same activation transaction that finishes capital import. On an active branch, the opening checkpoint in `topUp` synchronizes capital demand with the collateral state’s active cash. The sponsor pays `repairDeficit`: the active basket's deficit plus the repairable reserve's, which holds every unpaid claim finalized during runoff. A redemption can reduce that amount before inclusion. Maturity alone cannot.

The collateral ledger restores backing before reserving mature claims. Completed payouts and reserves made at par stay unchanged. If a fork seals the source collateral state first, mature claims stay with the source at the rate available at sealing.

Finalizing a claim during runoff already removed its cash from demand, so restoring the repairable reserve needs no underwriting. Compare active cash after reservation with demand at the opening checkpoint. An increase needs underwriting approval through `recordSettlementRepair`. The closing checkpoint releases any decrease. If all claims have matured, the entire restored balance is reserved and demand falls to zero.

## Reconcile one universe’s collateral

For each source separately, sum initial funding, mint deposits and top-ups. Subtract payouts and collected fees. The result must equal **active cash + escrow + remaining cash in reserves owned by this source**. Inherited reserve references contribute zero. Collection into deferred capital debt reduces collateral ledger escrow while the tokens stay in settlement until payment. Purchase fees go directly to capital.

[SettlementMath](settlement/SecurityPoolSettlementMath.sol) prices one basket at a time. For a partial burn of `s` shares from a question with supply `S` and weight `W`, the burned weight is `floor(W × s / S)`. For basket cash `C`, total weight `U` and fractional fee carry `R`, its payout is `floor((C × 10⁹ − R) × burnedWeight / (U × 10⁹))`. The last share takes the remaining question weight. Only the last weight in the basket takes all remaining cash.

| Quantity | Representation |
| --- | --- |
| Cash | Raw collateral token units, including fields ending in `AttoEth` |
| Net backing | Raw cash × 10⁹ less carry. Carry is already inside active cash. |
| Claim weight | `scaledQuestion` returns full-precision `units`. The `question` view returns `wholeUnits = ceil(units / 10⁹)`. Sum weights before rounding. |
| Principal and rate | Weight and weight per native second in `scaledQuestion`. The cash view rounds principal up to raw cash and rate down to raw cash × 10⁹ per second. |
| Stream replacement event | `claimUnitsPerSecond` gives the weight consumed each second. Its cash value depends on the collateral state’s backing. |

For example, a child with 50 raw cash backing 100 × 10⁹ weight and zero carry pays 15 for 30 × 10⁹ weight. A sibling with 100 cash pays 30 for the same weight. Neither payout changes the other child's claims.

## Check the time boundaries

Pool time orders checkpoints and finality. Add the collateral state’s `feeTimeOffset` to get native time, which determines when fee streams end. During a fork, a child can resume at the parent’s pool time with a larger offset. The pause earns no fees and does not extend the streams.

[FeeClock](settlement/SecurityPoolFeeClock.sol) integrates scheduled rates in native time. Only funded, enabled seconds count. Each question catches up lazily against the same history. Changing a rate or mode must first settle the old interval. The test **fee clock example** reproduces the timeline in the contract.

[Finality](settlement/SecurityPoolFinality.sol) uses pool time. Scheduling stops the stream. Equality with a deadline still permits cancellation. At time T past the child floor, a bulk freeze uses the deadline prefix through T − 1 less the previously consumed prefix. Individual freezes remove their entries instead. A burn from either reserve leaves that index unchanged.

## Reconcile a fork across universes

At a transaction boundary, read the settlement clone's collateral balance. For a fixture without unsolicited transfers, it must equal the sum of these amounts.

| Add once | Where to read it |
| --- | --- |
| Active cash for each open universe | `collateralStates.rawCash` |
| Collateral of each sealed universe not yet carried by a child, including collateral locked for good | `universes.availableForkCash` |
| Fee escrow and debt for every universe | `collateralStates.escrowedFees` plus `universes.owedCapitalFees` |
| Every frozen reserve's residual balance | `frozenStates.rawCash` by reserve ID, even if several descendants reference it |

A sealed collateral state retains a historical cash value. Counting that value alongside the cash assigned to children would double count collateral. For example, after sealing with 100 available, a child funded with 60 from the parent and 15 from auction proceeds leaves 40 available and holds 75 active. Custody grew by just 15. A second child can draw at most 40 from this parent.

The coordinator caps what chosen commitment may carry. After every chosen branch activates, `availableForkCash` equals its `lockedForkCash` plus less than one raw unit per chosen branch from rounding, and never changes again.

Follow `sealUniverse` and `createChildUniverse` in settlement. Then compare the [custody model](../../../ts/tests/auditSettlementCustodyFuzz.test.ts) with the [three-generation fork test](../../../ts/tests/statoblast/securityPoolForkGas.test.ts). The latter checks real token balances before and after each exit with up to 128 funded questions.

## Trace a capital change

Start at [CapitalLedger](capital/SecurityPoolCapitalLedger.sol). For a position change, identify the last checkpoint before any change in outstanding commitment. Capital credits holding income and vested purchase and resolution fees in proportion to commitment, regardless of price or vault health. Only income earned with zero total commitment enters `pendingBurnCash`. A later entrant cannot claim them.

| Boundary | Caller and permitted effect |
| --- | --- |
| Ledger checkpoint | Capital calls `checkpointCapitalFees`. Settlement-initiated operations use the same collateral ledger calculation locally and pass the result to `checkpointFromSettlement`. The custody lock guards collateral ledger writes and debt reservation. Capital applies the returned credit and demand locally after the call returns. |
| Reserve or release demand | A purchase calls `setDemand` before minting. An increase needs enough active capacity at the last accepted conservative price, even after expiry. `applySettlement` credits fees before reducing or preserving the reservation. The fork authority uses `synchronizeDemand` at sealing. |
| Repair | Under the custody lock, settlement pulls the deficit, reserves mature claims and records any increase in live demand. The capital checkpoint after repair runs outside that lock. |
| Payout | Settlement keeps deferred fees until the authorized capital ledger withdraws them. The collateral ledger has already released that escrow. |

[CommitmentIndex](commitments/SecurityPoolCommitmentIndex.sol) orders positions by health and tracks retirement reservations and distress independently of that order. In `transferTo`, check that both owners' existing fee entitlements survive, the source keeps its queue priority and a queued receiver is requeued. Repricing alone must never reset retirement priority. Compare the [position tests](../../../ts/tests/statoblast/securityPoolCommitmentIndex.test.ts) and [capital model](../../../ts/tests/auditCapitalLedgerModel.test.ts).

## Reproduce the checks

From the repository root with contract artifacts built, run

```sh
bun ./tooling/testing/bun-test.mts solidity/ts/tests/statoblast/securityPoolCollateralLedger.test.ts solidity/ts/tests/statoblast/securityPoolSettlementSnapshot.test.ts solidity/ts/tests/auditCollateralLedgerFuzz.test.ts
```

The [collateral ledger cases](../../../ts/tests/statoblast/securityPoolCollateralLedger.test.ts) exercise sibling forks and overlapping freeze paths. The [snapshot cases](../../../ts/tests/statoblast/securityPoolSettlementSnapshot.test.ts) check token custody and checkpoint ordering. The [eager model](../../../ts/tests/auditCollateralLedgerFuzz.test.ts) recomputes each question without persistent indexes. It checks both public views against the same backing and compares projected and executed burns. Use its seed settings to reproduce a failing sequence.
