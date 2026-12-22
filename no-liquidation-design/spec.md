# Statoblast without liquidation: design specification

Implemented on this branch: liquidation is removed from the contracts, and sections 3 and 4 replace it. `model.py` next to this file holds the fork economics model. Section 8 lists what the implementation changed or found.

## 1. Summary

REP backing protects claim holders only when the universe forks. Today liquidation tries to keep every position well backed so that a dishonest fork choice always costs more than it moves. This design moves the protection to the fork itself:

- **At a fork**, the market shows which branch is real. If one branch's REP is worth at least 80% of parent REP, that branch is *confirmed* and takes the collateral. One price report per fork can serve every pool. If no branch is confirmed, today's split applies.
- **Before a fork**, nobody is liquidated. A position earns fees and supports sales only for the part its REP backs. Owners top up to earn more, and newcomers can take the income.

Removed: takeovers, reward auctions, price-history triggers, free cuts, spare budgets, isolated bids and the takeover half of the liquidator bot.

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
| Choosing | Weeks 1–7 | Each owner pledges its position to one branch. Final. |
| Pricing | Week 8 | Choices are closed. The market confirms a branch, or does not. |
| Recapitalizing | Week 9 | As today: an auction covers any shortfall. |

The total length is unchanged. Choices close first, so nobody can wait for a failed confirmation and then pick the false branch.

There is one exception. A pool whose universe forked before it became active starts its own 7+1 weeks later and reads the existing result, so its owners know it when they choose. Bidders in a repair auction that is still open can know it too. If a branch was confirmed, a false choice gains nothing beyond 4.3. If none was, the pool has today's protection only.

### 4.2 Confirming a branch

One new contract, `ForkBranchOracle`, serves every pool of a Zoltar deployment.

1. During week 8 after a fork, anyone may open an OpenOracle report for a branch. It quotes **branch REP directly in parent REP**, so it needs no collateral price and no second report to compare with. The reporter supplies both tokens and gets them back.
2. A report opens with a fixed amount of **branch REP**: 0.05% of the branch's supply. Fixing that side keeps a truthful price of a nearly worthless branch affordable. Disputes can raise the size to 10 times that, so a corrector may need up to about 1% of supply. Several reports may run at the same time.
3. Each accepted price stands until the next one for that branch, or until the week ends. A report settled late cannot replace a price that was reported after it. Of two reports of equal age, the one that does not confirm wins.
4. One clock per fork starts with the first accepted price of any branch. That must happen at least 3 days before the end, or nothing can be confirmed.
5. A branch is **confirmed** if its price stood at 80% of parent REP or more for over half of the time on that clock. A rival that appears late therefore cannot qualify. It also means that honest reporters have 3.5 days in the worst case, because an attacker can start the clock at once, and at least 36 hours after a first false price.
6. If two branches qualify, none is confirmed.

The contract keeps only running totals. The result is final when the week ends. No closing transaction, price list or loop is needed.

**Why 80% of parent REP proves it.** One parent REP can be migrated into one REP of *every* branch. If the branches together were worth more than parent REP, anyone could buy parent REP, migrate it and sell the pieces. A branch at 80% therefore leaves at most about 20% for all others together, and nobody has to price them.

The reverse is not guaranteed. Migration is one-way, so a true branch can trade below 80% in a thin market or a contested fork. "Not confirmed" is a normal result, and the split must be acceptable without it.

### 4.3 Collateral split

```
own_b    = cash × C_b / (all commitment)
capped_b = own_b                                              if own_b ≤ C_b
         = C_b + (own_b − C_b) × max(0, C_b − 4 × (C − C_b)) / C_b     otherwise
base_b   = min(cash × C_b / C, max(capped_b, 0.6 × M × C_b))

No confirmed branch:
    carried_b = base_b

Branch w confirmed:
    carried_w = min(cash, max(base_w, M × C_w))
    others    = C − C_w
    carried_b = min( base_b × max(0, others − 4 × C_w) / others,
                     (cash − carried_w) × C_b / others )            for every other branch
```

- **`base_b` is today's rule with one new cap.** The cap only matters when a pool holds more collateral than commitment. A confirmation can create such a child. Without the cap, a small new commitment could take a large part of that child's collateral at its next fork. The cap fades out when a branch outweighs all others by more than four to one, so owners who all agree keep everything.
- **The confirmed branch carries up to `M` times its commitment.** It can take collateral that others left behind. With `M` = 2 and a fully used pool, half of the commitment on the true branch is enough to carry everything without an auction.
- **Confirmed commitment cancels up to four times as much opposing commitment.** If at least 20% of the commitment that chose is on the confirmed branch, all others carry nothing.
- **The effect is tied to stake.** A falsely confirmed branch carries at most `M × C_w`. A fully backed position gives up REP worth at least that much.
- **Without a confirmation, a pool whose commitment covers its collateral is split exactly as today.** For such a pool, blocking a confirmation gains nothing compared with now. The exception is risk 7 in 6.5.

The sum never exceeds `cash` and does not depend on the order in which branches start. Nothing uses the pool's price from before the fork, so a stale price does no harm. Collateral that no branch carries stays locked, as today.

An owner with REP but no commitment has no fork position. That REP stays with the owner in the parent, as today.

**Rejected:** weighting a position by its share of REP, or by the smaller of its REP and commitment shares. One owner could then add a lot of REP on the true branch, shrink everybody else's share and lock most of the collateral at no cost.

### 4.4 Repair auction

Unchanged. When the confirmed branch carries everything, there is no shortfall and no auction. Two redesigns were examined and dropped:

- **Selling REP without commitment** leaves a child with much collateral and little commitment, which is weak at its next fork.
- **A higher reserve or a competitive price with commitment attached** can raise less than today, or gives winners positions with about half the required REP.

### 4.5 Child universe

Chosen positions move with their REP, commitment and queue place. The child's latest accepted pool price from week 9 counts as its last accepted price, under the normal age limits: usually too old for owner actions, unless it was reported in the last hours. Without one, sales and owner actions wait for the first report. Activation also reserves the claims that the fork itself decided, so they never hold back an owner. If demand exceeds `E`, section 3 applies.

## 5. Parameters

| Name | Value | Reason |
| --- | --- | --- |
| Scarcity bonus | ½ | Simple, and income always rises with coverage |
| Price age for sales | 1 day | Limits sales against an old price |
| Price age for fees | 31 days | Providers must keep the price alive, and purchase fees must still vest in full |
| Pricing week | 7 days | Taken from the existing 8-week window |
| Minimum priced time | 3 days | A fake must stand for more than 36 hours |
| Confirmation | 80% | Leaves room for the 5% error of a report |
| Cancelling power | 4 | Matches 80/20: 20% honest commitment is enough |
| Reach of a confirmed branch | `M` | Never more than a fully backed position gives up |
| Branch report size | 0.05% of the branch's REP supply | To be tuned against the total collateral of all pools |

## 6. Security

### 6.1 What is claimed

1. **True branch confirmed.** Every other branch carries nothing, at any REP price, if at least 20% of the commitment that chose is on the true branch. A false chooser then gives up its pledge for nothing. Holders are paid in full without an auction if `M × C_w ≥ cash`; below that, the auction must raise the rest.
2. **No branch confirmed.** The split and the auction are today's if commitment covers the collateral. There are two costs. A child that holds more collateral than commitment can lose more than today if its next fork is contested and unconfirmed (6.5, risk 7). And owners must choose by the end of week 7 instead of week 8. An owner who misses that counts as not choosing.
3. **False branch confirmed.** This is worse than today. It needs a wrong price for more than half of the clock, at least 36 hours. A fully backed attacker does not gain from the split alone. It does gain if it can also buy its REP back cheaply because nobody else bids in the auction.

### 6.2 Results on the real contracts

Real contracts, two providers with 200 commitment each, 2x multiplier, 300 of claims. The attacker holds all No shares and chooses No. Yes is true. Fork cost is excluded.

| Case | Attacker, today | Attacker, new | Holders, today | Holders, new |
| --- | --- | --- | --- | --- |
| REP unchanged | −271 | **−421** | 300 | 300 |
| REP −50% | −61 | **−211** | 250 | **300** |
| REP −80% | +66 | **−84** | 190 | **300** |
| REP −80%, never reported before the fork | +66 | **−84** | 190 | **300** |
| REP −80%, one owner adds 9 times its REP on the true branch | not run | **−84** | not run | **300** |
| REP −80%, false branch reported only in the last 71 hours | – | **−84** | – | **300** |
| REP −80%, false branch reported at 100%, then corrected to 0.1% | – | **−84** | – | **300** |
| REP −98% | not run | **−8** | not run | **300** |
| REP −80%, false price stands 80 of 168 hours | – | **−84** | – | **300** |
| REP −80%, false price stands 90 of 168 hours | – | +66 | – | 190 |
| REP −80%, nobody reports, or first report too late | – | +66 | – | 190 |
| REP −50%, contested: true branch at 75% of parent | – | −61 | – | 250 |
| REP unchanged, false branch falsely confirmed | – | −121 | – | 200 |

Each case where the true branch was confirmed without a rival needed one report. These cases show that the rules work. They do not simulate a funded opponent fighting over the price.

These cases now run in `securityPoolForkBranchConfirmation.test.ts` with the production oracle.

### 6.3 Model results

200,000 random forks with 2–6 providers, `M` = 2. "Pays" means that choosing the false branch is profitable. The second figure adds buying back the attacker's own REP.

| Case | REP ≥ collateral: pays | True branch funded | REP < collateral: pays | True branch funded |
| --- | --- | --- | --- | --- |
| Today | 8.0% / 29.9% | 97.4% | 98.4% / 100% | 64.6% |
| New, true branch confirmed | 0.1% / 0.8% | 99.7% | 4.8% / 5.9% | 91.7% |
| New, not confirmed | 8.0% / 29.9% | 97.4% | 98.4% / 100% | 64.6% |
| New, false branch confirmed | 40.6% / 75.0% | 73.7% | 100% / 100% | 16.9% |

The 4.8% are forks where the false branch attracted more than four times the true branch's commitment. Results for `M` of 1.05, 1.5, 3 and 10 show the same pattern. With a confirmation, a crashed pool is funded to 81.9% at `M` = 1.05 and 98.7% at `M` = 10, so low multipliers stay weaker.

An outsider who adds fresh, fully backed commitment to a pool with 300 of collateral and 400 of commitment just before the fork loses with the true branch confirmed or none confirmed. With a false confirmation the outsider breaks even at best, or gains up to 150 on 300 of collateral if it also buys its REP back without competition.

A child with 300 of collateral and 150 of commitment keeps today's price margin at `M` = 2: a false choice by half of its owners first pays when REP has fallen by about 40%. An outsider with a cheap buyback can gain 16 there, against 24 under today's rule.

### 6.4 Why a false confirmation, or blocking a true one, is hard

- **Pushing a false branch up:** anyone with parent REP can mint its REP for nothing extra and sell it into the report.
- **Pushing the true branch down** sells real REP below its value, but the buyer needs parent REP. After seven weeks of migration there may be little left. An attacker who quotes slightly too low can use up the defenders' parent REP in a few rounds at a cost below 0.1% of supply. **Blocking a confirmation is therefore much cheaper than faking one.** The result is today's split, except in the children described in 6.5, risk 7.
- **An attacker can block without parent REP**, because a report far below the real price needs almost none. A defender needs about 0.056% of supply in parent REP to dispute it.
- **Confirming a second branch to cancel the first** requires the same as the first case, early in the week.
- **Stalling:** the 1% fee does not deter this, because it is paid in nearly worthless branch REP or falls away in self-disputes. OpenOracle allows same-price disputes that restart a report (#2132). They delay only that report. Honest users can open several at once and have at least 3.5 days.
- All pools depend on one public question, so one watcher protects everybody. The same fact makes it the most valuable target. Report size must reflect the collateral of all pools.

### 6.5 Remaining risks

1. **REP has crashed and no branch is confirmed.** Nobody reports in time, the fork is contested, or someone blocks the confirmation. The false choice pays, as it does today.
2. **Few owners choose the true branch and REP has crashed.** The auction may not raise the full shortfall.
3. **A false confirmation** is worse than today and can redirect collateral, which no price can do at a fork now. Stake limits, the half-time rule and open reporting are the protection.
4. **Coverage can stay low for a long time.** Sales stop and holders rely on a confirmation at the fork. Without liquidation, more pools will enter a fork with too little REP, so risk 1 weighs more than today. Pools that want one need a higher `M`.
5. **Parent REP may become scarce** after seven weeks of migration, which makes blocking cheap (6.4). REP pledged in pools is locked as well. Quoting a rival's REP in the candidate's REP would avoid this, because both can be minted, but needs one report per rival. This needs a check against real holdings, especially in small universes.
6. **Falls in REP may go unreported.** Only newcomers and better-backed providers gain from reporting one.
7. **A second contested fork soon after a confirmed one.** The child may hold up to `M` times its commitment until new providers join. If its next fork is not confirmed, dissent costs holders more than today. Example with 300 of collateral, 150 of commitment and unchanged REP:

| Commitment that chooses false | Holders, today | Holders, new | Attacker, new |
| --- | --- | --- | --- |
| 0 | 300 | 300 | 0 |
| 15 | 285 | 225 | −14 |
| 75 | 225 | 165 | −68 |

   The attacker loses too, but this allows cheap vandalism. If the next fork is confirmed, holders get 300, 285 and 225, the same as today, and the attacker gets nothing.

## 7. Existing issues

| Issue | Effect |
| --- | --- |
| #2123 | Fixed when the true branch is confirmed. Otherwise unchanged. |
| #2125 | Fixed when the true branch is confirmed. Otherwise unchanged. |
| #2108 | Fixed when confirmed, because a small dissenter causes no shortfall. Otherwise unchanged. A smaller minimum lot would be a separate fix. |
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

- `Pricing` is a separate fork phase between `Choosing` and `Recapitalizing`.
- The split is one pure library, `SecurityPoolForkSplitMath`. The factory deploys and binds one `ForkBranchOracle`. Nobody controls it.
- The `lockedForkCash` getter is gone. What no branch carries is `cash` minus the branches' shares.
- Removed: price history, liquidation bounds of the price, takeovers, isolated auction bids and the liquidator bot.

**Checked**

- A stateful fuzz test compares coverage, fees, burns, queue order, exits and custody with a plain scan of every owner. 600 random histories passed before the last fee fix and 300 longer ones after it, about 800,000 checks.
- The split was checked against its bounds for random pools with 1 to 5 branches and every possible confirmation.
- The fork cases of 6.2 run end to end, including the ones the design does not solve.

## 9. Open problems

1. **An unconfirmed fork after a REP crash** (6.5, risk 1) is the main one. It is no worse than before for the split, but without liquidation more pools can reach a fork with little backing.
2. **Cheap blocking** (6.4). Watchers must keep some parent REP. If that proves too weak, let a report quote a branch directly against a rival branch, since both can be minted from parent REP. It needs one report per rival that has commitment, so it is not in this version.
3. **Healthy owners can be stuck** while coverage is below demand. The higher rate per covered unit is the only pull for new backing.
4. **Nobody is paid to report a fall in REP.** Providers lose income when they do. Newcomers gain, and sales stop without a price, but between those a pool can look better backed than it is.
5. **A keeper for prices and branch reports** does not exist yet. The liquidator bot was removed, not replaced.
6. **Report size of the branch oracle** (0.05% of supply) has not been tuned, and no funded opponent has been simulated.
