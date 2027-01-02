# Reviewing a security pool settlement

Start at [Settlement](settlement/SecurityPoolCollateralCustody.sol) for token transfers and [SecurityPoolClaimLedger](settlement/SecurityPoolClaimLedger.sol) for the corresponding liability. The ledger's `settlementAuthority()` binding is the settlement clone. Only this clone writes to the ledger. Each universe has a separate `UniverseCollateralState` record in that ledger. Read `collateralStateIds(universeId)` on settlement to find its `collateralStateId`. The clone’s `securityPool()` binding points to the pool root.

## Trace a purchase

The pool prepares the branch and admits the question. Settlement then locks purchases and redemptions. It checks that the factory records the ledger for this pool, then reads the universe and question from the ledger. It checkpoints income at the old weights, collects the cash and the purchase fee, which it owes the underwriter ledger at once, reserves capacity, records the mint and refreshes the stream. The [policy](settlement/SecurityPoolSettlementPolicy.sol) supplies read-only calculations. Only settlement can reserve demand. Delivery comes last so a receiver sees the final question snapshot and funded fees.

## Trace a redemption

For a [complete-set](../../../../docs/reference/glossary.html#complete-set) redemption, the question ledger burns the shares and calls settlement once. Brackets mark the custody lock. The operation lock covers the settlement call through demand synchronization. The [transaction trace test](../../../ts/tests/statoblast/securityPoolSettlementSnapshot.test.ts) checks this order against the deployed contracts.

```text
QuestionLedger.redeemCompleteSet
├─ ShareToken.burnCompleteSets
└─ Settlement.redeemQuestionSettlement
   ├─ [Claim ledger accrues → reserves if mature → redeems → settlement records debt → collateral transfer]
   └─ Capital credits fees → synchronizes demand
```

1. Both redemption paths burn shares without a receiver hook. The winning-outcome lookup is read-only.
2. Under the custody lock, `_redeem` calls the claim ledger. Unless the universe is sealed, it charges fees through the current pool time. It then identifies the paying basket below. A mature claim first gets its own reserve, at par in a fully funded universe and at the current rate in an underfunded one. The claim ledger then reduces the question's supply, principal and fee rate. The rate scales with the remaining shares and its end stays fixed, so the fee stream needs no refresh. If the stream had a rate, `FeeStreamReplaced` reports the new one.
3. Settlement collects fee escrow into the [universe](../../../../docs/reference/glossary.html#universe)’s deferred debt, records a snapshot and sends collateral. A failed transfer reverts the entire transaction, including the original burn.
4. Outside the custody lock, capital credits the fees at the **old** underwriting weights, which determine how outstanding [commitments](../../../../docs/reference/glossary.html#underwriting-commitment) share fee income. Only then does it reduce demand. Vested purchase and resolution fees stay in their schedules until the next capital checkpoint.
5. The ledger checks the minimum payout and emits the remaining supply and question cash. A failed minimum check also rolls back the payment and burn.

| Claim at redemption | Paying basket | What to check |
| --- | --- | --- |
| Live | Active backing | Deduct earned fees before pricing the burn. |
| Mature and unsealed | New reserve | Price the entire question first, then price the burn against the rounded reserve. An underfunded basket releases it at the impaired rate. |
| Frozen here | Existing reserve | Use its remaining cash and weight. A bulk reserve can cover several questions. |
| Frozen in an ancestor | Ancestor only | Child quotes return zero and child execution reverts. |
| Active in a sealed source | Child only | `questionClaim` on the source can still show cash. `previewRedemptionNow` returns zero and execution there reverts. |

`questionClaim` on the claim ledger gives a question's whole supply and its cash at the last checkpoint. For execution, `previewRedemptionNow` on **settlement** passes the current pool time to the claim ledger's `previewRedemption`, which decides maturity and charges fees through that time, as a redemption does.

## Reconcile one universe’s collateral

For each source separately, sum initial funding and mint deposits. Subtract payouts and collected fees. The result must equal **active cash + escrow + remaining cash in reserves owned by this source**. Inherited reserve references contribute zero. Collection into deferred capital debt reduces claim ledger escrow while the tokens stay in settlement until payment. A purchase fee enters that debt directly.

[SettlementMath](settlement/SecurityPoolSettlementMath.sol) prices one basket at a time. For a partial burn of `s` shares from a question with supply `S` and weight `W`, the burned weight is `floor(W × s / S)`. For basket cash `C`, total weight `U` and fractional fee carry `R`, its payout is `floor((C × 10⁹ − R) × burnedWeight / (U × 10⁹))`. The last share takes the remaining question weight. Only the last weight in the basket takes all remaining cash.

| Quantity | Representation |
| --- | --- |
| Cash | Raw collateral token units |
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
| Collateral of each sealed universe not yet carried by a child, including collateral locked for good | `universes.availableForkCollateral` |
| Fee escrow and debt for every universe | `collateralStates.escrowedFees` plus `universes.owedCapitalFees` |
| Every frozen reserve's residual balance | `frozenStates.rawCash` by reserve ID, even if several descendants reference it |

A sealed collateral state retains a historical cash value. Counting that value alongside the cash assigned to children would double count collateral. For example, after sealing with 100 available, a child funded with 60 from the parent and 15 from auction proceeds leaves 40 available and holds 75 active. Custody grew by just 15. A second child can draw at most 40 from this parent.

The coordinator splits the cash by the pledged REP that chose each branch and caps what a branch may carry. After every chosen branch activates, `availableForkCollateral` holds the cash no branch carries, including rounding, and never changes again.

Follow `sealUniverse` and `createChildUniverse` in settlement. Then compare the [custody model](../../../ts/tests/auditSettlementCustodyFuzz.test.ts) with the [three-generation fork test](../../../ts/tests/statoblast/securityPoolForkGas.test.ts). The latter checks real token balances before and after each exit with up to 128 funded questions.

## Trace a capital change

Start at [UnderwriterLedger](capital/SecurityPoolUnderwriterLedger.sol). For a position change, identify the last checkpoint before any change in outstanding commitment. Capital splits holding income and vested purchase and resolution fees between [fully backed positions](../../../../docs/reference/contracts/questionledger.html#fee-custody-and-vesting) by commitment, at the latest repair price. While none is fully backed, all live positions share it. Unassigned income enters `pendingBurnCash` and cannot be claimed by a later entrant.

| Boundary | Caller and permitted effect |
| --- | --- |
| Ledger checkpoint | Capital calls `checkpointCapitalFees`. Price acceptance, `withdrawPrincipal`, takeovers, `settleFreeCut`, `setCommitment`, `setHealthTarget` and `tryExecuteReduction` ask it to reserve all claims already final, in one bulk step, before comparing backing with demand. Other operations leave them pending. Purchases and `finalizeQuestion` use the same claim ledger calculation locally, where purchases also reserve final claims, and pass the result to `checkpointFromSettlement`. Redemptions, question checkpoints and reports pass their fees and demand to `applySettlement`, which leaves vested fees in their schedules. The custody lock guards claim ledger writes and debt reservation. Capital applies the returned credit and demand locally after the call returns. |
| Reserve or release demand | A purchase calls `setDemandForPurchase` before minting. An increase needs an accepted price, which may have expired, and enough [backing for new demand](../../../../docs/reference/contracts/securitypoolfactory.html#purchase-capacity) one safety buffer beyond its conservative price. `applySettlement` credits fees before reducing or preserving the reservation. The fork authority uses `reduceDemandTo` at sealing. |
| Payout | Settlement holds every fee until the universe’s underwriter ledger tells it to pay an owner or burn unassigned income through `payCapitalFees`. It never pays more than it owes that universe. The claim ledger released the escrow of holding and resolution fees when they became owed. |

[CommitmentIndex](commitments/SecurityPoolCommitmentIndex.sol) orders positions by health. It also keeps one total of what all queued positions still want to give up, which must always equal the sum of their commitments minus their targets. Requests have no order. It keeps the last `PRICE_HISTORY` reports, which span the full reward duration. `_liquidationEpoch` finds the report that started the liquidation. A caller cannot choose it, so a takeover cannot restart the reward clock by naming a later report. Liquidation ends when a change restores full backing, which `_reinsert` decides, or when a report does, which `_recoverySinceChange` finds and `_applyRecovery` stores before the next change. Merging auction lots after a fork also ends the receiver's liquidation, even if the position stays short. A partial repair keeps the earlier health price in `startThreshold`, so it cannot move the reward clock. A report with the highest repair price of the shortage so far can move it later. `recordObservation` then averages the age of the shortage by size, and the part that this price adds starts at zero. In `takeOver`, check that both owners' existing fee entitlements survive, a queued source keeps its target and the receiver's commitment is active. Repricing alone must never change that total. Compare the [position tests](../../../ts/tests/statoblast/securityPoolCommitmentIndex.test.ts) and [capital model](../../../ts/tests/security/underwriterLedgerModel.test.ts).

## Reproduce the checks

From the repository root with contract artifacts built, run

```sh
bun ./tooling/testing/bun-test.mts solidity/ts/tests/statoblast/securityPoolClaimLedger.test.ts solidity/ts/tests/statoblast/securityPoolSettlementSnapshot.test.ts solidity/ts/tests/auditClaimLedgerFuzz.test.ts
```

The [claim ledger cases](../../../ts/tests/statoblast/securityPoolClaimLedger.test.ts) exercise sibling forks and overlapping freeze paths. The [snapshot cases](../../../ts/tests/statoblast/securityPoolSettlementSnapshot.test.ts) check token custody and checkpoint ordering. The [eager model](../../../ts/tests/auditClaimLedgerFuzz.test.ts) recomputes each question without persistent indexes. It checks both public views against the same backing and compares projected and executed burns. Use its seed settings to reproduce a failing sequence.
