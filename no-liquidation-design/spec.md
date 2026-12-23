# Statoblast without liquidation: design specification

Implemented on this branch: liquidation is removed from the contracts, and section 3 replaces it. Section 4 records the fork rules, which are unchanged. `model.py` next to this file holds the fork economics model. Section 8 lists what the implementation changed or found. Section 10 proposes a slow leak of short positions, section 11 a way to pay for prices, and section 12 a use for the fees that are burned today. All three are simulated, not implemented.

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
- Traders pay the same fee as today. Section 12 proposes to return the unearned part to them instead of burning it.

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
2. **Healthy owners can be stuck** while coverage is below demand. The higher rate per covered unit is the only pull for new backing. Section 12 looked for a stronger one and found none worth adopting. Handing a position to a newcomer, or redeeming complete sets to lower one's own commitment, would let them leave without lowering coverage relative to demand. The leak of section 10 does not solve this: it stops at `E = D`, where a healthy owner still has no room to leave.
3. **Nobody is paid to report a fall in REP.** Providers lose income when they do. Newcomers gain, and sales stop without a price, but between those a pool can look better backed than it is.
4. **A keeper for prices** does not exist. The liquidator bot was removed, not replaced. Section 11 proposes how fees could pay for items 3 and 4.

## 10. Proposal: shortfall leak

Not implemented. `leak_tree.py` is a prototype of the data structure and `leak_model.py` simulates the rates.

### 10.1 Rule

A **short** position has `r < N × c`, where `N = M × P` is the REP one unit of commitment needs. Today its owner loses only fee income. With the leak, part of what the position cannot back moves over time, with some REP, to owners who opted in as **absorbers**.

- **When:** only while `E < D`, after 3 days of shortage, rising to full speed over the next 14 days. The age of the shortage falls again at the same speed once the pool is covered. The leak and this clock pause when the last price expired more than 1 day ago, and paused time is never charged later.
- **How much:** the pool's uncovered commitment shrinks by a rate `k`, for example 20% a month, and never beyond what restores `E = D`.
- **What moves:** commitment, plus the bounty `g`, for example 10%, of the REP that this commitment needs. The owner keeps the rest of the REP, so the position becomes healthier while it shrinks.
- **Who receives:** absorbers whose REP exceeds a floor `h`, for example 125% of what they need, in proportion to that excess. Absorbing never takes them below the floor.
- **How it ends for an owner:** by topping up, or when the pool is covered. A position with at least `g` of the REP it needs loses at most `g / (1 − g)` of its *missing* REP while the price stays the same. One with less keeps its ratio and can shrink to nothing.

No REP is burned. Ethereum can burn stake because finality needs a share of the remaining stake. Coverage needs an amount of REP.

Example: two owners with 400 REP and 200 commitment each, demand 300, and REP halves. The leak ends when each owner has lost 22 REP and 56 commitment. Absorbers must supply 400 REP of backing. Moving equal slices of REP and commitment instead would cost each owner 200 REP for the same result.

This is a slow liquidation. It has no auction, no per-position clock and no liquidator, but owners can lose REP because the price fell.

### 10.2 Data structure

The leak must update every short owner and every absorber without visiting them.

| Structure | How it works | Fit |
| --- | --- | --- |
| Uniswap v3 ticks | Liquidity changes and fee growth are stored at price ticks. A price move handles every initialized tick it crosses. | Ratios must be rounded to ticks, and one large price change can cross many ticks in a single call. |
| Fluid vaults | Groups positions by debt ratio in ticks and liquidates in a loop over ticks. Branches record how liquidated ticks merged. Owners settle later. | The closest precedent. It has the same loop, plus branch bookkeeping. |
| Liquity stability pool | A running product and sum give each depositor's share of every liquidation in constant time. | Works for absorbers only, and their REP must sit in a separate pool. |
| Liquity redistribution | A running sum per unit of stake. | One fixed group. Here the groups change with every price. |
| **Lazy linear maps on the existing tree** | One pending update on each side of the price split. | No rounding to ticks, no loop over ticks or owners. **Chosen.** |

The commitment tree already orders positions by `r / c` and splits them at a price in `O(log n)`. It already leaves fee credits pending on inner nodes. The leak adds a pending 2×2 matrix to those nodes. For a step that shrinks uncovered commitment by the factor `s`, with `x = (1 − s) / (1 − g)`:

| Group | Update |
| --- | --- |
| Short, `r > g × N × c` | `r −= g × x × (N × c − r)` and `c −= x × (N × c − r) / N` |
| Short, `r ≤ g × N × c` | `r ×= s` and `c ×= s` |
| Absorbers above the floor | with `z = r − h × N × c` and `Z` its sum: `r += ΔR × z / Z` and `c += ΔC × z / Z` |

Why this works:

- **Sums need no owner loop.** The updates are linear in `(r, c)`, so a subtree's total changes by the same matrix as each member.
- **Order is preserved.** Each map keeps the order of `r / c` in its group. The boundaries at `g × N`, `N` and `h × N` are fixed lines of the maps, so no position crosses one during a step and nothing moves between nodes.
- **Steps can be merged.** At a constant rate and price, one long step equals many short ones. The limits (`E = D`, spare REP of absorbers) are linear in `1 − s` and are solved directly.
- **Pending maps combine** by matrix multiplication and settle when an owner is touched.

Results of the prototype, with integer arithmetic against a 60-digit reference:

| Owners at the start | Leak steps tested | Largest error in one position's REP or commitment | Tree nodes visited by a step, most | Owners that one price change moved across the line, most |
| --- | --- | --- | --- | --- |
| 10 | 942 | 48 raw units | 50 | 18 |
| 100 | 452 | 103 raw units | 67 | 80 |
| 1,000 | 126 | 129 raw units | 99 | 644 |
| 10,000 | 113 | 24 raw units | 133 | 7,499 |

About 20 more owners join during each run, and a fifth of the absorbers start without commitment. A raw unit is 10⁻¹⁸ of a token. No position was out of order by more than one part in 10¹². The last column is the work that a design which handles each crossing owner would face.

What the contracts would need:

- **Fees.** Pending fees are amounts today, shared by the weights at the time they are pushed. A leak changes those weights, so fees must become rates per unit of REP and commitment that combine with the matrix. The prototype does this.
- **A separate tree for absorbers**, because the two kinds of owner get different maps. A queued owner can leak but not absorb.
- **Queued reductions.** Commitment that leaks from a queued position can lower its target by the same amount, which keeps the requested reduction and the queue's reserved sums unchanged. A full exit already has target zero, so targets and their sums must become signed or full exits need their own rule. For full exits, and where the target would fall below zero, the reservation stays too high and holds back later requests until the position is settled. The prototype does not cover this.
- **Newcomers without commitment.** The index rejects a position without commitment and keeps such REP outside the tree. Absorbers must be allowed to start with none, or must join with the minimum commitment.
- **Very small positions.** A leak can shrink a position below the minimum commitment, or round its commitment to zero while REP remains. That REP must go back to the owner instead of being stranded. The prototype does not cover this.
- **Unclaimed repair auction lots.** They sit in the tree as one position, and each claim must match its REP and commitment exactly in proportion. A leak would break those claims. Either this position is exempt, or claims become shares of what it still holds. The prototype does not cover this.
- **Node bounds.** Each node stores the lowest and highest price threshold below it. Those must follow the maps too, for example by storing the REP and commitment of the outermost positions.
- **Rounding.** Totals and positions can differ by raw units. Payouts must round against the owner and must never rely on exact equality. An error at a boundary is harmless because the formulas meet there.
- **Order of work.** Every checkpoint credits fees, then leaks, then changes the price, demand or a position. A fork applies the last step before positions are chosen.
- **Not measured:** gas and bytecode size. Each settled node writes more storage than today.

### 10.3 Simulated rates

100 random pools of 20 owners with claims at 95% of commitment, a holding fee of 10% a year, the fee rule of 3.4 and an absorber floor of 125%. Owners start with 105%, 120%, 150%, 200% or 300% of the REP they need. 30% of these owners opt in as absorbers. Half never act. Everybody else, including outsiders, has a required yearly return between 5% and 35%, spread evenly. Owners top up when the extra fees of a year plus the REP saved from the leak within that year reach it. Outsiders join with their own healthy commitment or as absorbers, whichever pays more, and bring at most 2% of the missing REP per day. An owner that tops up adds a tenth of what it still lacks per day. The price pot's 10% is not deducted from provider income, so coverage is slightly overstated. A current price is accepted every day at no cost, unless stated otherwise. **These are assumptions, and the results depend on them.**

| `k` per month | `g` | REP ÷2: coverage day 30 / 90 | Mean loss of passive short owners by day 180 | REP ÷3: coverage day 30 / 90 | Mean loss of passive short owners by day 180 |
| --- | --- | --- | --- | --- | --- |
| none | | 81% / 81% | 0% | 62% / 62% | 0% |
| 5% | 10% | 84% / 86% | 1.8% | 67% / 71% | 3.5% |
| 10% | 10% | 85% / 89% | 3.2% | 70% / 77% | 6.2% |
| **20%** | **10%** | **87% / 91%** | **3.3%** | **73% / 81%** | **7.2%** |
| 20% | 5% | 85% / 87% | 1.0% | 67% / 72% | 2.0% |
| 20% | 20% | 92% / 97% | 9.4% | 81% / 91% | 21.9% |
| 20% | 30% | 94% / 98% | 13.9% | 85% / 93% | 36.0% |
| 50% | 10% | 88% / 91% | 3.3% | 73% / 81% | 7.1% |

- **The leak helps, but it is slow.** With 20% and 10% most pools are still short after 180 days, at 95% coverage on average after REP halves and 88% after it falls to a third.
- **The bounty limits the reason to act, not the rate.** An owner can lose at most `g / (1 − g)` of its missing REP, so topping up never saves more than 11% at `g` = 10%. At 20% a month it saves 10.4% within a year, at 10% a month 8.0%. That is why 50% a month is hardly better than 20%.
- **A higher `g` works faster and costs passive owners much more.**
- **A short dip is cheap.** If REP halves for 7 days and recovers, no owner loses more than 0.4% at any tested rate.
- **After a fall to a tenth,** coverage reaches 61% by day 90 at 20% and 10%, and passive owners lose 36% of their REP on average.

An earlier version of this section reported 94% / 98% for 20% and 10%. It treated the leak as a loss that repeats every year and gave everybody the same required return, which made coverage jump at 20% a month. Both are corrected.

**Without regular prices the leak barely works.** At 20% a month and `g` = 10%, after REP halves:

| A price is current | Coverage day 30 | Day 90 | Day 180 |
| --- | --- | --- | --- |
| every day | 87% | 91% | 95% |
| every 2nd day | 84% | 88% | 91% |
| every 4th day | 81% | 85% | 88% |
| every 7th day | 81% | 82% | 85% |

Pausing slows the leak, and the smaller saving also stops some owners from topping up.

**Without new REP the leak depends on spare REP in the pool.** The next test has no top-ups and no outsiders, at 20% a month and `g` = 10%. REP halves, and halves again on day 90. In the first group the richest owners start with 300% of the REP they need, in the second with 600%:

| Richest owners start with | Absorber floor | Owners opted in | Coverage before the second fall | 90 days after it | Owners short at the end |
| --- | --- | --- | --- | --- | --- |
| 300% | no leak | none | 81% | 46% | 100% |
| 300% | 150% | all | 81% | 46% | 100% |
| 300% | 125% | all | 85% | 46% | 100% |
| 300% | 110% | all | 88% | 46% | 100% |
| 600% | no leak | none | 81% | 51% | 81% |
| 600% | 150% | all | 91% | 59% | 89% |
| 600% | 125% | all | 92% | 59% | 89% |
| 600% | 110% | all | 92% | 60% | 89% |

With 300%, no owner has spare REP above the 150% floor after the first fall, or any at all after the second, so those rows cannot move. With 600% the leak adds up to 11 points, but in neither group does it restore full coverage. For that, new REP must come in.

**False prices.** REP is reported below its true value for some days in a healthy pool where no owner tops up. Largest loss of any single owner at 20% a month and `g` = 10%:

| Reported value | Shortage clock | 1 day | 3 days | 7 days | 14 days |
| --- | --- | --- | --- | --- | --- |
| a half | at zero | 0 | 0 | 0.05% | 0.35% |
| a fifth | at zero | 0 | 0 | 0.22% | 1.4% |
| a tenth | at zero | 0 | 0 | 0.50% | 3.3% |
| a half | already run | 0.07% | 0.22% | 0.51% | 0.99% |
| a fifth | already run | 0.31% | 0.92% | 2.1% | 4.1% |
| a tenth | already run | 0.70% | 2.1% | 4.8% | 9.4% |

However false the price, an owner loses at most the share that the leak moves in that time: about 0.7% a day at 20% a month. At 50% a month it is about 2.3% a day, or 28% over 14 days. The test includes an absorber with ample REP, which an attacker could supply, and comes close to both limits after 14 days: 9.4% of 9.9%, and 27.6% of 27.6%.

**Absorbing one's own leak.** Owners A and B hold 400 REP and 200 commitment each, demand is 300, and REP halves. A has 400 more REP. Floor 125%, after 180 days:

| A uses its 400 REP for | Other absorbers | A's REP | A's commitment | Covered part | Pool coverage |
| --- | --- | --- | --- | --- | --- |
| nothing | none | 800 | 200 | 100 | 67% |
| a top-up | none | 800 | 200 | 200 | 100% |
| absorbing | none | 817 | 244 | 183 | 93% |
| nothing | one with 2,000 REP | 778 | 144 | 94 | 100% |
| a top-up | one with 2,000 REP | 800 | 200 | 200 | 100% |
| absorbing | one with 2,000 REP | 785 | 163 | 113 | 100% |

**Forks.** Six owners, one of whom chooses the false branch, after REP has fallen to a fifth. Everybody who joined later chooses the true branch. The table shows holders' share of their claims, and in brackets how often the false choice pays:

| Fork on day | No leak | 10% a month, `g` = 10% | 20% a month, `g` = 10% | 50% a month, `g` = 20% |
| --- | --- | --- | --- | --- |
| 0 | 90% (80%) | 90% (80%) | 90% (80%) | 90% (80%) |
| 7 | 90% (79%) | 90% (77%) | 90% (76%) | 91% (60%) |
| 30 | 90% (79%) | 91% (69%) | 92% (66%) | 95% (46%) |
| 90 | 90% (79%) | 93% (68%) | 94% (49%) | 97% (35%) |

A crash just before a fork is not solved. The new REP that the leak attracts makes a later fork safer.

### 10.4 Gaming

- **An owner absorbing its own leak** cannot take REP out of the pool, and it adds real backing. Alone, it gains 17 REP from the other short owner but takes on 44 commitment. With a larger rival it does worse than by topping up.
- **Splitting a position in advance pays a little, and it is the main weakness of the leak.** See below.
- **Joining just before a step** gains nothing, because joining first settles the leak up to that moment.
- **Reporting a false low price** pays absorbers, who also take on the commitment. The loss grows with the error and with time, so the rate is the main limit. The grace only helps a pool that was not short before.
- **Reporting is no longer against everyone's interest.** Absorbers gain from reporting a fall, and short owners from reporting a recovery. Short owners also gain when nobody reports, because the leak pauses. Whether the bounty covers the cost of daily reports was not tested.
- **Stopping the clock** needs real backing, or an accepted price that is too high. After a real fall to a half, a false recovery accepted every third day lowers coverage on day 30 from 87% to 84%. Accepted every second day, it stops the leak completely and coverage stays at 81%. Preventing that relies on report disputes. Letting the age fall more slowly than it rises should help, but was not tested.
- **Buying sets to cause a shortage** cannot do so alone, because sales stop at `E = D`. It can make a small price fall enough to start the leak. The leak then stops as soon as that small gap is closed.
- **Absorbers can become short** if REP keeps falling, and then leak themselves. In the 600% test, 89% of owners ended short with the leak and 81% without it. A higher floor should leave absorbers more room but moves less REP.

**Splitting in advance.** Absorbers are rewarded for spare REP. An owner can create more of it by putting most of its REP behind a small part of its commitment. That part absorbs, and the other part leaks. The test compares one passive owner that splits with the same owner in one opted-in position, 180 days after the fall, at 20% a month. Largest gain of any tested split, as a share of the owner's REP value, without counting the extra commitment it takes on:

| REP the owner starts with | `g` = 10%, outsiders join | `g` = 10%, none join | `g` = 5%, outsiders join | `g` = 5%, none join |
| --- | --- | --- | --- | --- |
| 120% | 0% | 0.1% | 0% | 0% |
| 150% | 0.2% | 1.4% | 0.2% | 0.6% |
| 200% | 1.0% | 2.7% | 0.6% | 1.1% |
| 300% | 1.9% | 4.2% | 1.2% | 1.8% |

Without the leak, no split gained anything. The gain is small, but preparing costs little: the owner loses a few fees after a small fall. The harm to the pool is larger, because spare REP in one position does not cover another. If every owner opts in and puts 70% of its REP behind 10% of its commitment, or as near to that as a fully backed start allows (`g` = 10%):

| REP falls to | | Day 1 | Day 30 | Day 90 | Day 180 |
| --- | --- | --- | --- | --- | --- |
| 1/1.5 | no leak, nobody splits | 94% | 94% | 94% | 94% |
| 1/1.5 | leak, nobody splits | 94% | 97% | 99% | 100% |
| 1/1.5 | leak, everybody splits | 74% | 83% | 91% | 98% |
| 1/2 | no leak, nobody splits | 81% | 81% | 81% | 81% |
| 1/2 | leak, nobody splits | 81% | 87% | 93% | 96% |
| 1/2 | leak, everybody splits | 57% | 71% | 84% | 94% |
| 1/3 | no leak, nobody splits | 61% | 62% | 62% | 62% |
| 1/3 | leak, nobody splits | 61% | 73% | 81% | 88% |
| 1/3 | leak, everybody splits | 41% | 59% | 76% | 90% |

If everybody splits like this, the pool is worse covered than without any leak for the first 122, 74 and 36 days after the three falls, and better covered afterwards. With milder splits, such as 70% of the REP behind half of the commitment, that takes 37, 18 and 12 days. These are worst cases, not forecasts. A smaller `g` lowers the reason to split but also slows the leak. Other ways to share the leaked REP among absorbers were not simulated. Sharing it by all REP instead of spare REP would reward splitting less, but could push absorbers below their floor.

### 10.5 Recommendation

If the leak is built, start with `k` = 20% a month, `g` = 10%, 3 days of grace, a 14-day ramp and a floor of 125%. All of them should be fixed when a pool is created. A pool that wants no leak sets `k` to zero.

50% a month restores hardly more and triples what a false price can take. `g` = 10% is a compromise: 5% costs passive owners about a third as much but closes less of the gap, and 20% costs them about three times as much. No tested bonus replaces the bounty, except in pools with high fees (12.3).

The recommendation assumes a price nearly every day. Without a price keeper the leak is not worth building; section 11 proposes one.

Before implementing, decide whether the risk of splitting is acceptable. If many owners split, the leak lowers coverage in the first weeks after a fall, when a fork is most dangerous. Also measure gas for the matrix updates in the real tree, and decide whether owners accept losing REP slowly in return for coverage that recovers.

## 11. Proposal: fees pay for prices

Not implemented. Prices still come only from OpenOracle, which stays unchanged. `price_reward_model.py` simulates the budget. Amounts below are in ETH for a WETH pool. The rules never need a collateral/ETH price, so any collateral works.

### 11.1 Who pays

| Payer | Verdict |
| --- | --- |
| **A share of all fees** | Chosen. All providers and buyers use the price, so all of them share the cost. |
| **Fees burned because the price is old** | Chosen as well. They exist exactly when a price is needed. |
| Only fees burned for low coverage, before provider income | Rejected. With a 10% share, providers would earn the same at any coverage from 83% to 100%, so nothing would reward closing a gap of that size. |
| The owner who needs a price | Stays possible, but nobody reports a fall that way. |
| Absorbers of section 10 | They gain from a fall, but only when they expect one, and not in a healthy pool. |
| Buyers | A sale already needs a recent price. Charging the buyer who finds an old one punishes the first buyer. |
| New REP | REP belongs to the universe, not to one pool. |

### 11.2 Rules

1. **Pot.** Each fee checkpoint puts 10% of the eligible fees into a price pot, in collateral. It takes them before providers are paid, and the rest is split as in 3.4. Fees left unearned because the price is too old go into the pot completely. The pot holds at most 0.1% of claims. What does not fit is treated as if there were no pot.
2. **When.** A paid report can be requested once the last accepted price is 12 hours past its eligibility. Without any accepted price the 12 hours start at pool creation or child activation.
3. **How much.** The offer starts at 1/1024 of the pot and doubles every hour, so it reaches the whole pot after 22 hours. A price serves sales and the leak for about 24 hours. Reporters compete for the offer, which pulls it towards their real cost, including gas, without a gas or ETH price in the contract. Each paid report fixes its own offer at its request, and the winner of the round is paid that amount.
4. **Who gets it.** Paid reports of a round rank by request time, and only one of them is paid.
   - The first one wins if the feed completes it within one hour of its request, while its price is still fresh, and it passes the feed's other checks. Its price does not matter.
   - A later report may already have set a newer price. That alone does not make the first one fail. The feed stops at `NotNewer` before it tests freshness and a zero price, so the reward has to test those itself.
   - Otherwise it fails, and the next one wins, also if it passed earlier. A report that was deferred because of a high base fee fails too, unless somebody recovers it within the same limits.
   - The round ends when somebody wins or all have failed. A new round needs the previous one to have ended.
   - The ranking only affects the reward. Every accepted report sets the price at once.
5. **After a dispute.** The original sponsor is still paid if the report is accepted. A disputer earns from the wrong price, as today. Paying the last reporter instead would reward a same-price dispute that only takes over the reward.
6. **No duplicates.** A second paid request reverts while the first one is undisputed and still in time to be accepted. A dispute lifts this, so nobody can block the price by stalling one report.
7. **Size fixed at the request.** The feed checks a paid report against the claims, commitment and pledged REP at its request. Today it checks them at settlement, so anybody can void a report by depositing REP, which needs no price. A rival could use that to win the round for free. The accepted amount still limits how far commitment may grow, as today.
8. **No attached operations.** Owners who want to act in the same report use the existing request and pay for it themselves. An accepted report of that kind also restarts the 12 hours.

For example, A requests at 12:00 and B at 12:08, after A's report was disputed. B's report is accepted at 12:16 and sets the price. If A's report is completed by 13:00, while fresh, and passes, A is paid its offer from 12:00, although B's price is newer. Otherwise B is paid its offer from 12:08.

### 11.3 The settlement bounty must shrink first

Each report also carries an ETH bounty for whoever settles it. It assumes 5.3 million gas at three times (base fee + 10 nanoETH). Measured on the contracts, settlement used 0.42 to 0.78 million gas. Issue #1826 already found bounties of 25 to 230 times the gas.

| Base fee | Gas of the whole report | Bounty today | Proposed bounty |
| --- | --- | --- | --- |
| 1 nanoETH | 0.0014 ETH | 0.174 ETH | 0.0031 ETH |
| 5 nanoETH | 0.0064 ETH | 0.237 ETH | 0.0094 ETH |
| 20 nanoETH | 0.0253 ETH | 0.474 ETH | 0.0328 ETH |

A sponsor gets the bounty back only by settling first, and rivals compete for it. The model therefore counts all of it as cost.

Proposal for paid reports: `2 × 780,000 gas × (base fee + 1 nanoETH)`. The bounty must stay above the settler's gas, because otherwise only the sponsor settles and can choose whether its price still suits it (#1252). If the base fee roughly doubles or more within the 8 minutes, outside settlers may wait. The sponsor then still wants to settle, since it is paid only if the report is accepted in time. The separate limit on the settlement base fee stays as it is. The gas figure must be measured again once the pot and the leak are in the callback.

Settlers must still send more than 4 million gas, although they pay only for what is used. The settler in `bots/open-oracle-arbitrager` currently assumes that the whole callback limit is spent and would skip these bounties as unprofitable. It has to estimate the real gas instead.

### 11.4 Results

Holding fee 10% a year, 10% of it for prices, and reporters add 25% to their cost. A reporter is watching 80% of the time, in stretches of two hours on average. The base fee moves around the level shown. Purchase fees and unearned fees are left out, so a real pot is larger. "Usable" means recent enough for sales and the leak.

| Claims | Base fee | Time with a usable price: bounty today | Proposed bounty | Holding fees spent, proposed |
| --- | --- | --- | --- | --- |
| 10 ETH | 1 nanoETH | 0% | 8% | 9.8% |
| 50 ETH | 1 nanoETH | 0% | 31% | 9.9% |
| 150 ETH | 1 nanoETH | 0% | 78% | 10.0% |
| 500 ETH | 1 nanoETH | 7% | 100% | 7.9% |
| 500 ETH | 10 nanoETH | 5% | 54% | 10.0% |
| 5,000 ETH | 1 nanoETH | 62% | 100% | 1.1% |
| 5,000 ETH | 10 nanoETH | 38% | 100% | 5.9% |
| 50,000 ETH | 1 nanoETH | 100% | 100% | 0.7% |

**The bounty decides whether this works.** With today's bounty even 5,000 ETH of claims cannot pay for daily prices.

**Small pools cannot afford daily prices.** Reports become rarer instead of stopping. Claims needed for a usable price 95% of the time, searched in steps of 25%:

| Holding fee | Share for prices | Base fee 1 nanoETH | 10 nanoETH |
| --- | --- | --- | --- |
| 10% | 10% | about 280 ETH | about 1,700 ETH |
| 10% | 20% | about 140 ETH | about 850 ETH |
| 5% | 10% | about 540 ETH | about 4,000 ETH |
| 2% | 10% | about 1,300 ETH | about 9,900 ETH |

**Prices stay cheap only if somebody watches most of the time.** The offer keeps doubling while nobody does. At 5,000 ETH of claims and 1 nanoETH:

| A reporter watches | Time with a usable price | Holding fees spent | Reward compared with cost |
| --- | --- | --- | --- |
| 100% | 100% | 1.0% | 1.4 times |
| 80% | 100% | 1.1% | 1.5 times |
| 50% | 100% | 6.6% | 11 times |
| 30% | 97% | 10.0% | 22 times |
| 10% | 67% | 10.0% | 37 times |

The 10% share is the limit in every case. A high reward should also attract more reporters, which the model leaves out. Starting each round at half the last reward was tested too. It costs more when reporters watch half of the time, because one late report raises the next rounds.

The model assumes that reporters already hold the stake: at least 1% of claims in collateral and the same value in REP, for about 8 minutes. It does not price the risk of holding REP or a thin REP market. The offer would rise to cover those, up to the pot.

### 11.5 Gaming

- **A false price earns nothing extra.** The reward does not depend on the price. A report still loses to a disputer by its error on a stake of at least 1% of claims.
- **Waiting for a larger offer** works only for a reporter without rivals, and at most up to the pot.
- **Taking over a round.** A rival can dispute the first report at the same price in its last second and open its own. That alone wins nothing, because the first report stays first even if the rival's sets a newer price. The rival must keep the first one open for an hour, which takes 7 disputes with growing stakes. They cost about 0.11% of claims, slightly more than the largest pot. The stake floor of the pool adds to that. Without the ranking, one dispute for about 0.011% of claims would be enough.
- **Voiding the first report** by raising the pool's size no longer works for paid reports, because of rule 7. The cost is that a price can be accepted with a stake below 1% of a pool that grew after the request. New commitment still needs an accepted report that covers it. Extra pledged REP has no limit, but it only adds backing.
- **Choosing when to settle.** A sponsor could wait to see whether its price still suits it. The bounty pays outsiders to settle at once, and a report that is completed too late earns nothing, even if an old price would otherwise rank first.
- **Providers who stop reporting** lose their fees after 31 days as today, now partly to the pot. They could win that part back by reporting, but anybody else can take it first, and it is capped at 0.1% of claims.
- **Lower coverage never pays.** The pot takes the same 10% at any coverage, so provider income falls with coverage as in 3.4.
- **Delaying by disputes** (#2132) stays possible for 1.1% of the stake per dispute. It delays that report by one settlement period and lets another reporter join the round at the current offer. That reporter is paid only if the first one fails, so the main defence against a stalled price is still an unpaid report.

### 11.6 What changes

- **Capital ledger:** the pot, its share of each fee credit, and a balance per reporter.
- **Price feed:** a paid request with its recorded pool size, the offer, the ranking within a round and the smaller bounty for paid reports.
- **Bot:** a reporter mode in `bots/open-oracle-arbitrager`. It already reads markets, holds both tokens, settles and withdraws. Its settler needs the gas estimate from 11.3. No new bot is needed.
- **Contract tests for the ranking:** a first report that is overtaken while fresh, overtaken and stale, deferred and recovered in time, deferred and recovered too late, and disputed until the hour has passed.
- **Fork:** no reward is paid while a child prepares. At the fork the rest of the parent's pot is burned, at most 0.1% of claims. Each child starts with an empty pot.

### 11.7 Small pools

Two later options, neither simulated:

- **One feed for all pools with the same collateral and universe.** They need the same price, so they could share one report and its cost. The stake would have to cover the claims of all of them, and one bad price would reach them all. This is the only option that lowers the cost for everybody.
- **Tips.** Anybody could add collateral to a pot.

Until then a small pool still works as it does today: owners and buyers who need a price report it themselves.

### 11.8 Recommendation

Build it in this order: the smaller bounty, the pot with the rising offer, the bot's reporter mode, and only then the leak of section 10. Start with a 10% share as a pool setting fixed at creation. A pool that wants no paid prices sets it to zero, and should then not use the leak either.

## 12. Proposal: stop burning unearned fees

Not implemented. `leak_model.py` compares the rules.

### 12.1 Result

Section 3.4 burns the fees that nobody earned. The idea was to pay them to healthy owners, those with `r ≥ N × c`. **It does not work well: owners can get such a payment by splitting their position, and that lowers coverage.** The proposal is therefore:

1. **Providers earn as in 3.4.** The bonus goes to every covered unit.
2. **The price pot takes its share first,** as rule 1 of 11.2 describes: 10% of the eligible fees, and all fees that accrued while the price was too old, until the pot is full.
3. **Holding fees that are still left over go back to the traders who paid them,** instead of being burned.
4. **Unearned purchase and resolution fees go into a credit that pays traders' later holding fees** (12.4). Only what is left at a fork, or has no open claim to go to, is still burned.

Healthy positions in *other* pools get nothing. Their REP does not back this pool's claims, so the payment would buy no safety here. Anybody could also open a small healthy pool to collect it.

### 12.2 Why not pay healthy owners

Three alternatives were compared with today's rule. **Double** pays every covered unit up to 2 times the normal rate instead of 1.5. **Healthy only** pays short owners the normal rate and gives today's bonus to healthy positions, at most 3 times the normal rate per unit. **Everything** gives all unearned fees to healthy positions.

Example: claims of 300 and yearly fees of 300. Short owners cover 200. A newcomer covers part of the rest and earns:

| Newcomer covers | Today | Double | Healthy only | Everything |
| --- | --- | --- | --- | --- |
| 5 | 6 | 7 | 15 | 100 |
| 20 | 23 | 25 | 49 | 100 |
| 50 | 54 | 58 | 71 | 100 |
| 100 | 100 | 100 | 100 | 100 |

**Everything** fails at once. The newcomer earns 100 whether it covers 5 or 100, so nothing rewards adding backing. Healthy owners would also keep all fees that a false low price takes from others.

**Healthy only** looks better, but one owner can hold several positions. It can put much of its REP behind a small part of its commitment. After a fall that part is still healthy and collects the bonus. Change in the income of an owner that starts with 200% of the REP it needs, and puts half of it behind a quarter of its commitment, while the others do not split:

| REP falls to | 1/1.25 | 1/1.5 | 1/2 | 1/2.5 | 1/3 | 1/4 |
| --- | --- | --- | --- | --- | --- | --- |
| Healthy only | 0% | −11% | −32% | +3% | +16% | +100% |

Under today's rule and under **Double**, no tested split gained anything. Splitting also hurts the pool, because spare REP in one position does not cover the other. If every owner puts 80% of its REP behind half of its commitment, or as near to that as a fully backed start allows:

| REP falls to | 1/1.25 | 1/1.5 | 1/2 | 1/2.5 | 1/3 | 1/4 |
| --- | --- | --- | --- | --- | --- | --- |
| Coverage without splitting | 100% | 95% | 81% | 69% | 61% | 46% |
| Coverage with splitting | 95% | 86% | 72% | 62% | 55% | 44% |

That loss is as large as anything the rule gains in 12.3.

**This holds for every rule that treats all positions with `r ≥ N × c` alike.** If their units count as 1, a position that backs a share `q` of its commitment must count for at least `q` per unit. Otherwise its owner would do better with a fully backed part and an empty one. Owners cannot rearrange a position after a fall, but they can prepare for one, as above. Among these rules, today's already gives short owners the least, because it counts exactly `q`.

**Two rules without a threshold are safe against splitting.** Both share today's bonus by a weight that never counts two positions for more than one with the same totals. No split gained anything in 100,000 random pools, or in the test above.

- **Margin:** by `min(c, r / (m × N))`, simulated with `m` = 1.5. A position needs 150% of the required REP to count fully, one with 100% counts two thirds, and one with 50% counts a third.
- **By REP:** by `r`, without an upper limit.

Both favour well-backed owners more than today's rule does, but they bring in no more backing: in every case of 12.3, coverage stays within one point of today's rule. They are an option if rewarding well-backed owners is a goal in itself. Margin is then the better one. By REP also pays for REP that the pool does not need, and an owner that holds most of the claims can gain a little there by backing less.

### 12.3 Results

Same model as 10.3. It does not include splitting, so it flatters **Healthy only** and **Everything**. Coverage on day 180, and in brackets the mean REP that passive short owners lose. The leak runs at 20% a month:

| REP falls to | Holding fee | Leak | Today | Double | Healthy only | Everything |
| --- | --- | --- | --- | --- | --- | --- |
| 1/2 | 10% | none | 81% | 81% | 82% | 85% |
| 1/2 | 10% | `g` = 5% | 90% (1.0%) | 90% (1.0%) | 90% (1.0%) | 92% (1.1%) |
| 1/2 | 10% | `g` = 10% | 95% (3.4%) | 95% (3.5%) | 95% (3.4%) | 96% (3.5%) |
| 1/3 | 5% | none | 61% | 61% | 61% | 68% |
| 1/3 | 5% | `g` = 5% | 69% (0.9%) | 70% (1.1%) | 73% (1.2%) | 78% (1.8%) |
| 1/3 | 5% | `g` = 10% | 84% (5.9%) | 84% (6.0%) | 85% (6.1%) | 87% (6.5%) |
| 1/3 | 10% | none | 62% | 64% | 69% | 80% |
| 1/3 | 10% | `g` = 5% | 78% (2.0%) | 79% (2.2%) | 81% (2.3%) | 87% (2.7%) |
| 1/3 | 10% | `g` = 10% | 88% (7.2%) | 89% (7.3%) | 90% (7.4%) | 93% (7.6%) |
| 1/3 | 20% | none | 79% | 82% | 86% | 92% |
| 1/3 | 20% | `g` = 5% | 88% (3.3%) | 89% (3.5%) | 91% (3.5%) | 95% (3.5%) |
| 1/3 | 20% | `g` = 10% | 94% (8.7%) | 95% (8.9%) | 96% (8.9%) | 98% (8.7%) |

- **Even without splitting, "Healthy only" adds at most 7 points,** and at most 4 next to a leak.
- **"Double" is safe against splitting but adds at most 3 points.** Traders get less back, and near full coverage one more unit of backing can earn its owner as little as 0.02 of the normal rate, compared with 0.51 today.
- **No bonus replaces the leak's bounty.** At a 10% fee, "Healthy only" with `g` = 5% restores less than today's bonus with `g` = 10%.
- **The fee level matters more than who gets the bonus.** A pool with a 20% fee and `g` = 5% does about as well as one with a 10% fee and `g` = 10%, and its passive owners lose less than half as much.

### 12.4 Returning fees to traders

Holding fees are taken from the pool's active collateral, and every claim is a share of that collateral. Leaving the unearned part there works like a lower holding fee. No list of traders is needed.

- **Only fees charged for time are returned.** Settlement also passes tiny rounding amounts from purchases, redemptions and final questions on as fees. Those must stay fees. Otherwise the only holder of a tiny claim could buy and redeem repeatedly to push up the value of a share until sales fail (#1832).
- **No open claims, no return.** The fees are burned then.
- **Later fees must not grow.** Fees remove claim units at a fixed speed, and a return raises the value of each unit. Without a correction, one claim of 100 whose 10% fee is fully returned for a year would pay 11.1 in the next year instead of 10. One running factor for the whole pool, raised by every return, can correct this: later fees remove fewer units by that factor. A new question records its first principal as credited units times the factor, so it pays the normal rate on its cash. The target value that decides whether a pool is funded moves with the factor, and a child inherits it together with the claim units.
- **Order.** A checkpoint takes the fees, fills the pot, credits providers and returns the rest, all before demand or weights change.
- **The claims that paid get it back.** A question stops paying holding fees once its end is scheduled. Final questions are set aside first, as today, and the return goes to the claims that stay active. All payers of the interval are among them.
- **Demand** never rises. It only falls more slowly than today. A short pool therefore stays short slightly longer, and its providers earn slightly less over time. The model keeps demand constant and does not show this.
- **Value.** Together, claims never get back more than the holding fees just taken from them. The return is split by claim, so a claim whose own holding fee has ended can gain a little from the others.

**Purchase and resolution fees** vest over time, while claims come and go. Paying their unearned part straight to the open claims is unsafe. If only one tiny claim is left, it would collect everything, and its value per unit could rise so far that new sales fail on rounding. They go into a **credit** instead:

- Whatever the pot does not take is added to the credit.
- At each checkpoint the credit covers the part of the holding fees that is not returned already. Traders pay nothing until it runs out.
- With the factor above, providers and the pot receive the same amounts at a checkpoint with the same demand. Only the payer changes.
- A tiny claim saves only its own holding fee. The rest waits for later traders.
- No cash moves for this. Settlement keeps the holding fees it would have handed over, and the capital ledger pays providers from the credit it already holds.
- A sealed pool charges no holding fees. The credit left at a fork is burned, and so are fees that go unearned after it. Children start without a credit.

### 12.5 Gaming

- **Backing less never paid under today's split.** In 200,000 random pools, one more unit of healthy backing earned its owner at least half of the normal rate, or 0.46 after the pot. The same holds for a short owner that adds REP but stays short.
- **An owner that also holds claims** gets part of the unearned fees back. Even with all claims in one hand, backing less did not pay. In that extreme case it also costs nothing, because the owner pays the fees to itself.
- **Claim holders gain from low coverage and old prices,** up to the holding fee they pay plus the purchase and resolution fees that go unearned in that time. A 10% holding fee is 0.027% of claims a day. Blocking prices by disputes costs about 0.011% of claims for each period of about 8 minutes, or about 2% a day, so it does not pay unless the other fees that vest are far larger. A false low price risks a stake of at least 1% of claims.
- **Buying claims to use the credit** only lowers the buyer's holding fee, together with everybody else's. The buyer pays the purchase fee first.
- **Buying claims just before a return** gains nothing. A sale settles all fees first, and sales stop while the pool is short or the price is old.

### 12.6 What changes

The fee formula and the commitment index stay as they are. Only unearned fees move:

- **Settlement:** a new operation puts holding fees back into the active state without creating claim units, and lowers `owedCapitalFees` by the same amount. It reports fees charged for time and rounding amounts separately, and keeps the running factor of 12.4. It must run in the checkpoint that took the fees, before anything withdraws them.
- **Capital ledger:** it reports the unearned holding fees to settlement and uses the demand after the return. The return is the unearned part plus what the credit covers. It also stores the credit, which must never be counted as earnings, and keeps `pendingBurnCash` for the fork.
- **Tests:** a short pool, a price that is too old, a large question that becomes final during the interval while a small one keeps paying, an earnings claim in the same transaction, a credit larger than all holding fees of one tiny claim, a fork with credit left, a tiny sole holder that keeps buying and redeeming while credit is available, rounding amounts with no open claims, a long question whose fee stays the same after years of returns, a new question opened after them, and the same question in a funded child. Redeem afterwards and check that custody adds up.

### 12.7 Recommendation

Keep the fee rule of 3.4, return unearned holding fees to traders, and use the credit for the other fees. That ends nearly all burning and makes a short pool cheaper to hold. It does not restore coverage. The leak does that, with the risk of splitting described in 10.4. Pools with fees near 20% can use a leak bounty of `g` = 5% instead of 10%.
