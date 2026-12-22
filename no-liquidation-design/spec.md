# Statoblast without liquidation: design specification

Implemented on this branch: liquidation is removed from the contracts, and section 3 replaces it. Section 4 records the fork rules, which are unchanged. `model.py` next to this file holds the fork economics model. Section 8 lists what the implementation changed or found.

## 1. Summary

REP backing protects claim holders only when the universe forks. Liquidation tried to keep every position well backed all the time so that a dishonest fork choice always costs more than it moves. This design drops that:

- **Before a fork**, nobody is liquidated. A position earns fees and supports sales only for the part its REP backs. Owners top up to earn more, and newcomers can take the income.
- **At a fork**, the protocol does not judge which branch is true. Collateral follows the owners' choices, up to the existing limit, and each branch auctions REP to refill what it lacks. If a branch's REP is worthless, its auction raises nothing. The fork rules are the ones from before this change.

The price is an accepted risk: after a large fall in REP the auction cannot raise enough, and holders lose (section 6).

Removed: takeovers, reward auctions, price-history triggers, free cuts, spare budgets, isolated bids and the liquidator bot.

## 2. Terms

| Symbol | Meaning |
| --- | --- |
| `D` | Demand: collateral that backs outstanding claims before a fork |
| `cash` | Collateral the parent holds when it is sealed at the fork (`fork.cash`) |
| `M` | Pool security multiplier, e.g. 2.0 |
| `P` | Last accepted conservative price, REP per collateral |
| `r_i`, `c_i` | A position's pledged REP and its commitment |
| `e_i` | Covered commitment: `min(c_i, r_i / (M × P))` |
| `E` | Sum of `e_i`. Zero while the universe has never accepted a price |
| `κ` | Coverage: `min(1, E / D)`, or 1 when `D = 0` |
| `C_b` | Commitment that chose branch `b` |
| `C` | Commitment that chose any branch |

## 3. Before a fork

### 3.1 Coverage

A position is only `(r_i, c_i)`. It has no unhealthy or liquidating state. `e_i` follows from the last accepted price and is never stored. The commitment tree returns `E` as (commitment of fully backed positions) + (REP of the others ÷ (M × P)).

Uncovered commitment `c_i − e_i` earns nothing and supports no sales. It returns by itself when REP recovers or the owner tops up.

### 3.2 Owner actions

| Action | Rule |
| --- | --- |
| Deposit REP | Always allowed while the universe is open. No price needed. |
| Withdraw surplus REP | Fresh price. The remaining REP must still back the owner's whole commitment at its health target. No pool-wide test. |
| Raise commitment | Fresh price, the whole new commitment backed, report exposure limit. As today. |
| Lower commitment or exit | Fresh price and `E ≥ D` after the reduction. Otherwise it queues. |

- When `E ≥ D`, an owner may drop the uncovered part of its commitment freely, because `E` does not change. While `E < D` nobody can. Otherwise a short price dip would let owners shed their obligation and leave after the recovery.
- The covered part of a reduction must fit in `E − D`.
- Earlier requests in the queue reserve their full requested amount, as today. Reserving only the covered part would need a new index by queue order and price together. A partial reduction must leave at least the minimum commitment.
- An owner who exits gets all remaining REP back. There is no penalty for having been underbacked.
- Without demand nothing relies on the REP, so everybody can leave however low the price is, in queue order. A fresh price is still needed.

New providers can join at any time. Their covered commitment raises `E`, which lets earlier providers leave. This replaces takeovers. Exit is not guaranteed: when demand uses all coverage, a healthy owner can withdraw surplus REP but must wait for redemptions or a newcomer to leave completely.

### 3.3 Sales

A purchase must fit within covered commitment minus `D`, counting only the retained part of queued positions, as today. The last accepted price must not have expired more than 1 day ago. Redemption never depends on price or coverage.

### 3.4 Fees

For fees `F` accrued over an interval:

```
paid     = F × κ × (1 + ½ × (1 − κ))      split between positions by e_i
unearned = F − paid                        burned through the existing path
```

- At full coverage nothing changes.
- When coverage falls, each covered unit earns up to 1.5 times the normal rate. That attracts top-ups and new providers.
- Total provider income still rises with coverage: 62.5% of `F` at κ = 0.5, 94.5% at κ = 0.9. Providers never receive more by letting coverage fall. Whether topping up beats other uses of the REP depends on the pool's fee rate.
- Traders pay the same fee as today.

Rules for the implementation:

- Credit holding fees and both vesting streams at the old demand and old weights, then change demand or weights.
- Fees that accrue more than 31 days after the last accepted price expired are unearned. That is the 1-day sale grace plus the longest purchase-fee period, so a purchase fee always vests in full. A price that was current at the fork stays current.
- Vesting fees are released exactly up to the limit. Holding fees of one interval are split by time. Anyone can checkpoint, so an interval need not be long.
- Before any price, a child counts all commitment as covered for fees, for up to 31 days.
- Every checkpoint first reserves the claims of questions that are already final, so they stop counting as demand.
- Round `paid` down once and burn the rest.
- A child that opens without enough collateral stays in runoff, as today: no sales and no holding fees. Low coverage alone is not runoff.

## 4. At a fork

### 4.1 Timeline

| Phase | Length | What happens |
| --- | --- | --- |
| Choosing | Weeks 1–8 | Each owner pledges its position to one branch. Final. |
| Recapitalizing | Week 9 | An auction covers any shortfall. |

### 4.2 Collateral split

```
own_b     = cash × C_b / (all commitment)
carried_b = max(own_b, min(cash × C_b / C, 0.6 × M × C_b))
```

Commitment that chose a branch also carries the collateral of commitment that chose none, while the total stays within 60% of the REP value the multiplier requires. The sum never exceeds `cash` and does not depend on the order in which branches start. Collateral that no branch carries stays locked.

An owner with REP but no commitment has no fork position. That REP stays with the owner in the parent.

### 4.3 Repair auction

A child that receives less collateral than its claims need sells the REP that did not choose it. Two redesigns were examined and dropped:

- **Selling REP without commitment** leaves a child with much collateral and little commitment, which is weak at its next fork.
- **A higher reserve or a competitive price with commitment attached** can raise less, or gives winners positions with about half the required REP.

### 4.4 Rejected: letting the market confirm a branch

An earlier version priced each branch's REP in a separate oracle for one week. A branch worth at least 80% of parent REP was confirmed and took the collateral first. It was built and tested, then removed:

- The protocol should not decide which branch is true. The auction already lets the market do that.
- A fixed threshold gives very different results just above and below it.
- Blocking a confirmation was cheap, a false one could redirect collateral, and nobody was paid to report.

### 4.5 Child universe

Chosen positions move with their REP, commitment and queue place. The child's latest accepted pool price from week 9 counts as its last accepted price, under the normal age limits: usually too old for owner actions, unless it was reported in the last hours. Without one, sales and owner actions wait for the first report. Activation also reserves the claims that the fork itself decided, so they never hold back an owner. If demand exceeds `E`, section 3 applies.

## 5. Parameters

| Name | Value | Reason |
| --- | --- | --- |
| Scarcity bonus | ½ | Simple, and income always rises with coverage |
| Price age for sales | 1 day | Limits sales against an old price |
| Price age for fees | 31 days | Providers must keep the price alive, and purchase fees must still vest in full |

## 6. Security

### 6.1 Results on the real contracts

Two providers with 200 commitment each, 2x multiplier, 300 of claims. The attacker holds all No shares and chooses No. Yes is true. Fork cost is excluded.

| Case | Attacker | Holders |
| --- | --- | --- |
| REP unchanged | −271 | 300 |
| REP −50% | −61 | 250 |
| REP −80% | +66 | 190 |

`securityPoolForkEconomics.test.ts` runs these cases.

### 6.2 Model results

`model.py`, 200,000 random forks with 2–6 providers, `M` = 2, and at least one owner on each side. "Pays" means that choosing the false branch is profitable. "With buyback" adds buying back the attacker's own REP in an auction without competition.

| Pledged REP is worth | False choice pays | With buyback | True branch funded, average |
| --- | --- | --- | --- |
| at least the collateral | 8.0% | 29.9% | 97.4% |
| less than the collateral | 98.4% | 100% | 64.6% |

The split and the auction are unchanged by this design. What changes is how often a pool reaches a fork with little backing, because nothing forces owners to restore it. The model does not estimate that.

### 6.3 Remaining risks

1. **REP has fallen far before the fork.** The false choice can pay, and the auction cannot refill the true branch. Holders lose even without an attacker if owners disagree. Pools that want more margin need a higher `M`. Even while pledged REP is worth more than the collateral, holders are not always made whole.
2. **Coverage can stay low for a long time.** Sales stop, but nothing restores the REP.
3. **Falls in REP may go unreported.** Only newcomers and better-backed providers gain from reporting one.
4. **A child can hold more collateral than commitment** until new providers join. A contested second fork then moves collateral with little REP behind it. With 300 of collateral, 150 of commitment and unchanged REP, holders get 285 if 15 of commitment choose false and 225 if 75 do. The attacker loses 2 and 8, or gains 15 and 75 if it buys back its own REP in an auction without competition.

## 7. Existing issues

| Issue | Effect |
| --- | --- |
| #2123, #2125, #2108 | Not fixed. They concern the fork split and the auction, which are unchanged. |
| #2094, #2095, #2098, #2107, #2109 and the liquidation issues of PR #2091 | The mechanism they concern is removed |
| #2131, #2132 | Not fixed. Buying sets just before a fork and stalling reports remain separate problems. |

## 8. What the implementation changed and found

**Fixed while testing**

| Finding | Fix |
| --- | --- |
| Fees of partly covered positions were credited but never paid out | `claim` pays both fee balances. A stateful fuzz test found it. |
| A long gap between checkpoints burned purchase fees that had vested in time | The fee streams now release exactly up to the end of the price grace |
| A 7-day fee limit burned part of every purchase fee when nobody reported again | 31 days |
| Claims that were already final still counted as demand until somebody finalized them | Every checkpoint and every activation reserves them |
| A zero price would have made every position fully covered | The feed rejects it |

**Changed**

- Removed: price history, liquidation bounds of the price, takeovers, isolated auction bids and the liquidator bot.

**Checked**

- A stateful fuzz test compares coverage, fees, burns, queue order, exits and custody with a plain scan of every owner. 600 random histories passed before the last fee fix and 300 longer ones after it, about 800,000 checks.
- The fork cases of 6.1 run end to end, including the one the design does not solve.

## 9. Open problems

1. **A fork after a REP crash** (6.3, risk 1) is the accepted limit. Letting holders redeem complete sets while owners choose would reduce the collateral at risk without judging branches. Redemption stops at the fork today.
2. **Healthy owners can be stuck** while coverage is below demand. The higher rate per covered unit is the only pull for new backing. Handing a position to a newcomer, or redeeming complete sets to lower one's own commitment, would let them leave without lowering coverage relative to demand.
3. **Nobody is paid to report a fall in REP.** Providers lose income when they do. Newcomers gain, and sales stop without a price, but between those a pool can look better backed than it is.
4. **A keeper for prices** does not exist. The liquidator bot was removed, not replaced.
