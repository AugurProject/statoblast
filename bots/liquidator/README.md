# Statoblast liquidator

The liquidator monitors selected security pool/universe pairs authenticated against the canonical `SecurityPoolFactory`. Its dashboard shows capital, distressed positions, reduction blockers, and funded takeover candidates. Dry-run is the default; live execution requires a signer, the configured RPC agreement, canonical contracts, and explicit automation settings.

The signer funds security pool takeovers within explicit principal, commitment, wallet-reserve, and gas limits. Acquired underwriting remains an economic obligation; projected future fees do not guarantee a profitable repair. Begin paused in dry-run mode and review candidates before enabling execution.

## Contents

- [Operator setup](#operator-setup)
- [Universe and security pool selection](#universe-and-security-pool-selection)
- [Security pool operation](#security-pool-operation)
- [Independent market consensus](#independent-market-consensus)
- [Strategy controls](#strategy-controls)
- [Configuration keys](#configuration-keys)
- [Execution lifecycle](#execution-lifecycle)
- [Development](#development)
- [Upgrading](#upgrading)

Behaviour shared with the other bots (environment variables, the signer lock, the RPC agreement requirement, dashboard access, and the market consensus settings) is in the [shared bot guide](../README.md).

## Operator setup

### Docker Compose

Compose requires `runtime.uiPort` to remain 4183, matching its internal port mapping and health probe. To use a different listener port, run the bot outside Compose or update the mapping, probe, and `ZOLTAR_BOT_COMPOSE_UI_PORT` together.

From this directory, build and start the bot:

```bash
docker network inspect zoltar >/dev/null 2>&1 || docker network create zoltar
docker volume create zoltar-bot-signer-locks >/dev/null
docker compose up --build --force-recreate
```

On Windows, run `start.bat` from this directory. It stops the stack, rebuilds the image, and recreates the container with `docker compose up --no-build --force-recreate`.

On first start, the container creates a paused, dry-run configuration in its named volume. Open `http://127.0.0.1:4183`; the dashboard does not require a username or password. [Dashboard access](../README.md#dashboard-access) explains the host-loopback pairing and what a network-bound listener requires.

Save the chain and RPCs in **Chain and RPC connectivity**, finish the remaining configuration, and resume only after reviewing the saved settings. Run `docker compose down` to stop the bot and `docker compose up` to start it again. The named volume preserves its configuration, history, and recovery state.

Compose shares one [signer lock](../README.md#signer-lock) with the other bot containers on the host, and passes `ZOLTAR_BOT_RPC_QUORUM` through from the host. The [environment variables](../README.md#environment-variables) table lists every variable, including `SCAN_BLOCK_TIME_MS`.

### Bun

From the repository root, install once, then enter the project:

```bash
bun install --frozen-lockfile
cd bots/liquidator
install -d -m 700 .state
install -m 600 config/operator.example.json .state/operator.json
bun run run
```

Set `ZOLTAR_LIQUIDATOR_CONFIG` to use another operator file. The bot accepts no command-line arguments. It refuses to load a configuration or durable state file that is a symbolic link, is not owned by the bot user, or has a mode other than `0600`. The dashboard defaults to `http://127.0.0.1:4183`.

A direct Bun process needs an external supervisor.

### Chain and RPC connectivity

The dashboard's **Chain and RPC connectivity** form is the source of network and endpoint selection. It chain-checks the read, public-submission, and independent quorum RPCs before saving them. An initially unconfigured process remains paused with its dashboard available and begins scanning only after a verified selection is saved. Same-chain RPC changes apply at the next scan. A chain profile includes its signer, markets, selections, strategy, RPCs, and runtime state path. Profiles are private sibling files beside the active operator file, and a newly created profile receives a separate chain-named recovery state path. This prevents transactions and scan state from crossing chains. Docker and direct Bun use the same in-process switching behavior.

Each chain profile saves its own [RPC agreement requirement](../README.md#rpc-agreement-requirement). The default is `1`, so the primary read RPC is sufficient and independent quorum RPCs are optional. Select agreement `2` in **Chain and RPC connectivity** and configure two independent quorum RPC URLs when that chain must retain a two-reader policy. For a critical pool, price, vault, or candidate snapshot, the configured number of readers must respond and every responding reader must agree exactly before a transaction is sent.

Live security pool automation also requires read RPC support for sender ETH balance overrides on `eth_estimateGas`. Gas estimates override only the simulated sender's ETH balance so a node's default gas allowance cannot turn an unaffordable opportunity into an ambiguous contract revert. They preserve the signing fee policy, pinned block, contract code and storage. The configured gas budget, real wallet reserves and exposure limits still apply; final padded simulation and signing use the real balance without overrides. An RPC that rejects this capability stops preflight before any transaction intent is created.

Zoltar, the security pool factory, and WETH addresses come from the selected network's canonical deployment manifest: `mainnet-deployment-addresses.json` or `sepolia-deployment-addresses.json` in the repository-root `docs/` directory. The bot checks contract code at these addresses and reports the checked block while waiting for deployments. An absence of pools is a separate empty state; it does not mean Zoltar is missing.

A configured bot keeps its dashboard available when retryable RPC transport unavailability prevents startup validation. It reports `connectivity-degraded`, shows per-endpoint health in the dashboard, and retries with bounded backoff. `/healthz` provides process-liveness checks without dashboard authentication. The supplied Compose service checks that endpoint and uses `restart: unless-stopped` if the bot process exits unexpectedly. Contradictory chain, malformed response, or other safety validation failures stop startup instead of being treated as an outage.

### Switching chains

To operate on Sepolia, choose Sepolia in the dashboard's **Chain** selector and confirm the switch; while live execution is armed the confirmation asks for a typed phrase. The bot saves the current profile, pauses at a safe scan boundary, releases its current chain and state locks, and loads Sepolia without exiting the process or restarting the container. The first switch creates a clean profile with a chain-named durable state file. Switching back restores the saved mainnet settings and recovery state, but the bot remains paused until you explicitly resume it. Only the selected profile is active at one time. In-place switching requires both profiles to use the same `runtime.once`, `runtime.ui`, `runtime.uiHost`, and `runtime.uiPort` values so the running process and browser retain their operating mode and dashboard origin. The bot rejects an incompatible profile before changing any file.

### Settings and going live

The dashboard's Settings page is grouped into setup steps with a jump bar: **1 · Connect** (chain and RPCs), **2 · Markets** (approved universes, market configuration), **3 · Liquidation policy** (strategy and automation), and **4 · Go live** (execution signer, submission, execution mode). Each form's save button unlocks only after an edit differs from the loaded values and its panel shows an **Unsaved changes** badge until it is saved. Saving one panel keeps unsaved edits in the others.

Startup verifies every configured quorum endpoint before the first scan. An unavailable endpoint keeps the process in connectivity-degraded mode until startup verification succeeds. Subsequent scans use the configured quorum threshold.

Keep live execution off until the factory, WETH, signer, selected security pools, RPC endpoints, gas limits, and REP limits have been reviewed. The **Execution mode** panel under Go live lists every prerequisite the bot enforces (execution signer, chain and RPC endpoints, independent quorum RPCs, canonical contracts, delivery) plus advisory rows for approved universes, supported security pools, and market evidence, and keeps the live switch locked until the required rows hold. Enabling it pauses the bot and reserves the signer for this process; resume through the readiness check to start signing. A memory-only signer arms live mode in the running process alone: the saved file keeps paused dry-run mode so a restart cannot execute without its key. `runtime.execute` in the operator file remains the startup mode.

Submission and signer:

- `submission.mode` may be `public` or `private` and is edited in the **Submission** panel; private relays are checked against the selected chain before they are saved. The mode cannot change while a pending transaction sent under the current mode awaits recovery, while recovery resolves the original transaction or its same-nonce cancellation. Security pool transactions use the same signed-transaction delivery policy.
- `privateKey` is stored in the local operator file only when explicitly saved. The dashboard never returns it.

## Universe and security pool selection

Use the **Security pools** page to select a security pool address and universe. Selection does not approve that universe or enable execution. The bot authenticates each selection against the canonical factory and universe registry before using its capital state.

Approve the root or truthful child universe in Settings. Approvals are saved per chain profile; more than one direct child outcome of the same fork cannot be approved. Both selection and universe approval are required for acquisitions. The bot does not decide fork outcomes. Prepare the child underwriter ledger in the Statoblast interface, select and approve that child, then use an explicit fork-choice instruction below or the Statoblast interface to record your choice.

## Security pool operation

Select addresses and universes on the **Security pools** page, then edit limits and automation under **Security pool policy** in Settings. The saved file represents each selection as `{ "address": "0x…", "universeId": "0" }` in `selectedSecurityPools`, with at most 16 selections. Every default security pool exposure and funding limit is zero, `allowFundedTakeovers` is false, and the example remains paused with dry-run execution and no approved universes.

The monitor checks the constructor seed's canonical factory origin, security pool factory and Zoltar, capital authority, commitment-index authority, universe, and canonical REP token. It authenticates auction controllers, engines, and the capital auction delegate before exposing winning bids as targets. All reads, including owner and wallet balances, use one confirmed block; reorgs invalidate the snapshot. Live scans and final execution reads require the configured RPC quorum. A missing or unreadable managed scope blocks acquisitions instead of being counted as zero exposure.

Position discovery reads at most `maximumPositionsPerScan` historical IDs per managed scope per cycle. Latency grows with historical position count; discovery is not instant and does not guarantee execution. A fixed sweep boundary prevents new append-only registrations from extending the current sweep. The cursor survives restart, wraps to revisit old positions after lazy reduction or health rekeying, and resets after detected canonical-head replacement. The panel labels the page and next cursor; it does not present the page as all distressed positions. Reduction previews report ready, earlier-request, spare-capacity, demand, and import blockers. A reduction is marked stalled after the same commitment is observed [queued](../../docs/reference/glossary.html#commitment-reduction) and unchanged for `stalledReductionSeconds`. Timing starts with this operator's observation, not the original request. The latest 256 queued positions per scope retain those observations; an evicted position starts a new observation period when revisited.

Previously selected security pool/universe pairs remain in durable exposure history even after deselection, including unapproved or forked universes. Their owner principal is reread before every acquisition. An exported parent requires its authenticated chosen child universe to be included in managed scope history; add that child to `selectedSecurityPools` before continuing. This does not approve the child for execution. The total cap covers the signer’s ledger principal, the winning lots of its unclaimed auction bids (which the account view excludes), and a conservative full-inventory reserve for bids that may still win. The bot enumerates its own bidder history before evaluating exposure. It cannot discover manually funded security pools that were never selected. Add all managed scopes before enabling automation. The signer’s own positions and winning bids remain excluded from external-profit candidates. History is limited to 64 explicitly managed scopes and is never silently evicted. Keep the durable state file when upgrading or restarting. Scope-history exhaustion requires operator reconciliation; there is no automatic pruning. Each chain profile has separate history. Do not use another process or wallet to submit transactions for the same signer while this operator is armed.

To enable funded takeovers, first set the owner's exact health target through the Statoblast security pool interface, select the security pool and approve its universe, configure positive principal, commitment and REP funding limits below, set the optional **Takeover income horizon** in Settings (`takeoverIncomeHorizonSeconds`), and review dry-run candidates. Enable **Funded takeovers and earnings claims**, then use the existing Go live and Resume controls. Independent market evidence, signer locking, pending recovery, and gas ceilings still apply. The saved policy is also the policy used by execution; editing the bot target does not change the owner’s on-chain health target.

| `securityPoolPolicy` key | Default | Meaning |
| --- | --- | --- |
| `allowFundedTakeovers` | `false` | Permit earnings collection, approvals, principal funding, and bounded takeovers after live mode is armed. Price reports also need `maximumReportCollateral`. |
| `maximumPositionsPerScan` | `32` | Entries per registry page per scope per cycle; 1–256. Position and auction-bid registries have separate pages. |
| `maximumPrincipalRep` | `"0"` | Maximum owner principal in one security pool/universe. |
| `maximumTotalPrincipalRep` | `"0"` | Maximum principal across every retained managed scope. |
| `maximumCommitmentCollateral` | `"0"` | Maximum resulting owner commitment in one security pool/universe. |
| `maximumOwnFundingRep` | `"0"` | Maximum new owner REP funded for one candidate. |
| `maximumReportCollateral` | `"0"` | Maximum WETH placed in one [price report](#price-reports). Zero never opens a report. |
| `takeoverIncomeHorizonSeconds` | `0` | Fee projection horizon; zero excludes future fee projections; a sufficient takeover reward can still permit a repair, maximum 31,536,000 seconds. |
| `minimumNetRewardEth` | `"0.001"` | Minimum net ETH value. A single takeover includes projected fees and deducts three transaction gas budgets. A prefunded batch or earnings claim deducts one gas budget and excludes projected fees. |
| `walletReserveEth` | `"0.01"` | ETH retained in the wallet in addition to transaction gas budgets. |
| `targetHealthFactorBps` | `15000` | Required exact receiver health target; 10,000–1,000,000. The bot never changes it automatically. |
| `stalledReductionSeconds` | `3600` | Unchanged observation period before a reduction warning; 1–31,536,000 seconds. |

The ledger quotes a takeover as if it had removed the target’s eligible share of spare commitment. The share depends on live backing and demand. A full fill applies the cut even when it is below the minimum commitment. The ledger trims the cut to leave at least the minimum before transfer. A partial fill applies the same fraction of both the cut and the reward, rounded down separately. If the cut and transfer together leave the source at or below its queued target, its request is complete. When backing covers demand, all unsupported commitment is eligible. In that case the ledger rejects takeovers. Only the owner can apply a free cut, which never goes below the pool minimum. The bot skips the position.

After a fork, owners who chose a branch share the [REP that its auction did not sell](../../docs/explanation/collateral-repair-auctions.html). Each share joins its owner's position when the branch activates, so the pledges the bot reads already include it.

A covering price stops takeovers. A new pool shortage restarts the reward clock, and a report that raises a shortage [can move it later](../../docs/explanation/liquidations.html#deepening-shortage). Each takeover names the [report that started the liquidation](../../docs/reference/contracts/securitypoolfactory.html#liquidation-bounds), which the bot reads from the commitment index with the other terms. If a report fully backs a position and a later one leaves it short again, the bot names the later start, even if the pool stayed short. Reward calculations use the REP shortfall after subtracting the full cut allowance from commitment, even if the minimum size limits the actual cut. The reward starts at zero and grows linearly over two hours. The [reporter fee](../../docs/explanation/liquidations.html#reporter-fee) counts toward the same maximum. The maximum is twice that current shortfall. The reward available at any moment is also limited by the vested share of the pledge held at the report that started the clock plus any REP added since. Earlier payouts count against that limit, and the [liquidation reference](../../docs/reference/contracts/securitypoolfactory.html#liquidation-bounds) gives the exact split while a reporter fee is due. The shortfall already reflects earlier fills. A tiny repair may never cover gas. A full deposit can still restore the remainder. The receiver keeps earlier fills and rewards. The repair is sized from backing remaining after the takeover reward and reporter fee; partial fills receive a proportional takeover reward and cannot collect the same vesting twice. The takeover reward becomes pledged receiver principal, not wallet income. Minimum-size remainders can close, crediting the original provider with any pledged REP not paid as the takeover reward or reporter fee. Both the takeover reward and receiver-funded REP count toward exposure limits; the owner’s conservative funding price and `strategy.walletReserveRep` still apply.

For a single takeover the planner values the pledged takeover reward at the conservative price, adds the estimated fee income of a new receiver over the configured horizon, then deducts three transaction gas budgets. It does not treat receiver-funded principal as profit, expense or spendable gas funding. With a nonzero horizon, the bot simulates two ledger checkpoints at the same snapshot block using the RPC provider’s `eth_call` time override. It counts only scheduled [holding fees](../../docs/reference/glossary.html#holding-fee) between 12 minutes after the snapshot (allowing for funding and signing) and the configured horizon after that. A question contributes no further income once its fee stream expires. A failed simulation or an ignored time override disables projected income for that pool. During live scans and before submission, the bot counts projected income only when every responding reader agrees on the amount and horizon. Otherwise it evaluates that pool using the takeover reward alone. Readers must still agree on accrued fees and all other current state. The bot caps the estimate at the annual rate on checkpointed demand, replaces the source’s backed amount with the estimated remainder, and counts the funded transfer as fully backed. Partly backed positions earn nothing, so including their backing can only lower the estimate. A receiver that already has commitment in the pool may earn most of the fees before the takeover, so the bot projects no extra income for it. Pool rounding, future demand and actual rewards can change the result. The estimate excludes capital illiquidity and outcome risk. The bot skips standalone unpaid removals. Purchases and exits account for current REP backing without processing individual cuts. Fully backed positions share all fees by commitment. A partly backed position earns only while no position is fully backed. The reward joins the receiver's pledge. Only REP above both the health target and the [20% safety buffer](../../docs/explanation/liquidations.html#safety-buffer), which is 125% of the position's minimum backing, can be withdrawn, so a reward can stay pledged after a takeover.

Before screening individual takeovers, the bot looks for two to eight positions on the same WETH pool scan page that the signer can take over with REP already in the ledger. It ranks full quotes and smaller repairs by minimum REP reward, taking at most one quote per position. A batch can end with one smaller repair. That repair can change the share of spare capacity available to other positions, so no later leg relies on the earlier fraction. A batch excludes auction claims and new funding. The bot checks cumulative principal and commitment throughout the inclusion window. The final smaller repair allows up to 10 attoREP of rounding from earlier fills, keeping its reward floor positive. The bot applies that margin before checking funding and profit. Before submission it rechecks the exact repair amount and signed floor against the fresh quote. Each minimum reward must cover at least an equal share of one configured gas budget at the conservative price. Together they must also cover `minimumNetRewardEth`. A dry run logs the candidate IDs and their estimated net value. Rewards remain pledged, so the wallet still needs ETH to pay gas.

The bot gives an eligible batch priority over single takeovers. The first transfer pledges **all idle REP** already at that ledger, including funding deposited earlier for a different target. That REP becomes part of the receiver's position and is no longer available for an unused-funding withdrawal. A receiver with a queued reduction cannot take over. Queued sources need no special handling.

The bot simulates the exact ordered `takeOverBatch` call. Earlier fills can change later allowances and rewards. For single and batched takeovers, the signed minimum is 1% below the quoted reward, so a trace deposit from the owner does not breach the minimum. The takeover can still fail if the signer has no spare REP to cover the slightly smaller reward. A takeover can also earn up to 1% less than the profitability check assumed. Each leg checks its own minimum reward and the signer's cumulative exposure limits, and a failed leg reverts the entire batch. If a batch exceeds the gas limit or configured gas budget before signing, the bot drops the lowest-ranked quote and retries progressively smaller profitable batches down to two positions. It checks each smaller batch against fresh data and simulates its exact calldata before signing. If no batch fits, a quote changes or simulation unanimously reverts, individual takeovers remain eligible in the same cycle. Conflicting RPC evidence still pauses execution. A successful receipt must show the expected transfers in order before the bot clears the funding journal. Missing or inconsistent transfer evidence blocks reconciliation and leaves the intent pending for review.

A full quote can close a position when the leftover commitment would fall below the minimum. The bot also prices a smaller transfer that leaves the source backed and at least the minimum size. For singles it keeps a profitable prefunded full quote first, then tries this smaller repair before taking an arbitrary partial or adding funds. The smaller repair must fit the REP already at the ledger, the receiver’s minimum position, and the same reward and exposure checks. A transfer below the minimum can go into an existing position. The initial quote allows one minute for planning and signing. For both single and batched repairs, the bot rechecks the original amount before submission at the latest quote and after another 25 blocks of reward vesting, assuming 12 seconds per block. It skips a repair that would leave the source underbacked at either point. Missed slots and delayed public transactions can extend that window. Changes in price, demand or earlier fills can still change how much the source needs by inclusion. A lower reward for similar gas may make this option uneconomical.

Execution performs one durable transaction per cycle: bounded REP approval if needed, owner principal funding if needed, then takeover. Approval covers potential source commitment within the own-funding limit and wallet reserve, so a growing takeover reward cannot cause endless exact-approval retries. The planner can use a profitable partial fill backed by current principal. It checks the largest partial through the signed transaction window. Falling demand can increase the cut and reduce the paid repair before inclusion. It prices a partial at the lowest reward share it can receive in that window and signs that share as the minimum reward. If no such fill is available, it budgets the full repair through deposit inclusion, finality, a rescan and the signed transaction window. It skips repairs that would exceed wallet or policy limits. For a growing full repair, the bot requests the projected upper amount and lets the ledger size the fill at inclusion. On-chain bounds still apply.

Each stage estimates its exact transaction at one quorum-agreed block, uses the largest successful estimate, and adds a 3,000,000-gas checkpoint reserve before applying the 20% plus 10,000 gas allowance for simulation and signing. For a direct takeover, the operator can lower the signed fee ceiling to fit `maximumGasCostEth` while retaining its padded gas limit and the current block fee plus priority tip. Other stages skip if the gas budget cannot cover their full fee ceiling. For example, a raw 4.2 million gas estimate becomes a signed 8.65 million gas limit after the reserve and padding. At 1 nanoETH per gas base fee plus a 2 nanoETH per gas priority tip, its minimum ceiling costs 0.02595 ETH, so it cannot fit a 0.02 ETH budget. The final takeover estimate is available only after its funding prerequisites are satisfied. After each prerequisite it waits for canonical finality and scans again. Immediately before persisting and submitting each signed intent it rechecks every managed scope, the target, demand and total commitment, owner policy, market evidence, funding, and exposure. The final `takeOverWithBounds`, `takeOverBatch` or `takeOverRepairAuctionBid` transaction atomically checks owner principal and commitment caps, target health consent, price epoch, the report that started the liquidation, and minimum quoted takeover reward. It pledges idle REP only up to the signed maximum, and any excess stays free. The operator submits at most one security pool transaction per cycle. If a takeover opportunity expires before submission and no transaction is pending, the bot skips it and checks later candidates in the same cycle. Known opportunity changes found during revalidation before broadcast are skipped and screened again next cycle; authentication or conflicting quorum evidence still pauses execution. A finalized takeover revert with quorum-confirmed changes in the price epoch, demand, pool coverage or target, or a universe that had forked, frozen or started importing can end the cycle and trigger a fresh scan. This exception is available once per 300 blocks and is tracked across restarts. Other submitted reverts pause execution and require review. Confirmed bot funding is journaled with its original target. A successful takeover consumes that journal only when its receipt shows the ledger transferring the target. If that target becomes ineligible, the operator can return the tracked amount that remains free and withdrawable to its wallet. It rechecks the original target, independent pricing, current balances and gas reserves before signing. It never reduces commitments to fund this unwind; committed REP and funding predating this journal remain under manual capital controls.

Expiry keeps the last accepted price and the clock running. A new accepted report reprices the repair and ends liquidation if it restores full backing. After expiry the bot requires independent market evidence even in advisory mode. Expiry alone cannot explain a reverted takeover. A question that becomes final after signing can, because the takeover first removes its claims from demand. The bot already plans without the claims of questions that are final at the scanned block. When projecting funding for a growing repair, the bot includes time for inclusion, finality and a rescan for each prerequisite (REP approval or deposit). The executor checks the current allowance to decide whether approval is needed. It also checks independent market evidence and signed consent bounds. A new accepted price epoch requires a new quote. If the signer has a pending operations report on the price feed, for example one it opened itself or one created by hand with the shared SDK `buildSecurityPoolPriceOperationsRequest`, the bot finds it on the feed, waits through disputes, then settles it or recovers a failed callback. While that report is pending, its capital counts toward exposure caps and the signer's free principal in that security pool is not automatically withdrawn.

The same security pool automation toggle also enables collection of the owner's earned fees with `claimEarnings`. Earnings are collateral only, so collection needs no REP price or market evidence. The earned collateral must cover one configured transaction gas budget plus `minimumNetRewardEth`, and the wallet must separately retain enough ETH for gas. Collection occurs in its own cycle and credits the wallet. No security pool execution reserve needs to be funded.

Winning bids appear as **Auction bid N** until claimed. The protected unclaimed auction position is never a keeper target. Discovery reads one bounded position page and one bounded auction-bid page per scope, each limited by `maximumPositionsPerScan`, with separately persisted cursors and fixed sweep endpoints. The bot simulates the claim of each winning bid at the scan block and quotes the resulting position. If the bidder already has a position, a keeper’s claim leaves distressed lots separate. The keeper can take over those lots without acquiring the existing position. A keeper’s claim also leaves a healthy win separate from a position that is not fully backed. If another caller already claimed the bid, the bot drops that candidate and discovers the bidder’s ordinary position on a later sweep. It never pays for a standalone claim transaction.

Targeted reduction service remains available in the security pool interface or SDK. Bids, own capital management and fork choices can also be scheduled as explicit one-shot operator instructions below. Private intents that expire or become uncertain use the existing recovery/reconciliation flow; the bot does not blindly replay a price-dependent security pool intent. No security pool is deployed or approved automatically.

### Price reports

A healthy position starts liquidating only when a price report is accepted. With `maximumReportCollateral` above zero, the bot can open that report itself and attach one takeover to it. The takeover runs in the transaction that settles the report, so another keeper cannot take the position first. It earns the reporter fee: 2% of the maximum payout, capped at a tenth of the collateral a report must post for the pool’s exposure ([the configured minimum plus 1% of exposure](../../docs/explanation/liquidations.html#reporter-fee)), paid in REP. The ordinary takeover reward starts at zero and does not count.

The bot proposes the independent market price exactly. It requires current market evidence even when markets are advisory. It looks for scanned positions that would start liquidating at that price, simulates the pool at settlement, and picks the takeover with the highest net value. A takeover already available at the accepted price always comes first.

A report has these costs and limits:

- **Settlement bounty.** The bot deposits it in ETH. At the pool's default 10 nanoETH priority fee per gas it is roughly 0.3 ETH, and it grows with the base fee. A settler earns a share that grows from zero to the whole bounty over five minutes after the report can settle, and the rest returns to the bot. The bot aims its settlement at the first block that can include it, so it counts one settlement transaction as the cost, at twice the current base fee plus the priority tip and never more than the bounty. With `pollMilliseconds` above 12 seconds, or if the RPC provider cannot simulate the next block, it may settle later. If it cannot settle in time, another settler can earn up to the whole bounty. The bot opens a report only when the reporter fee covers that cost, three gas budgets, one more gas budget for each missing price feed approval, and `minimumNetRewardEth`. Projected fee income does not count. Small positions rarely qualify.
- **Settlement gas budget.** Settling signs for about 10 million gas. The bot opens a report only if `maximumGasCostEth` covers that gas at twice the current base fee plus a 2 nanoETH tip, which is about 0.022 ETH at a base fee of 0.1 nanoETH and 0.04 ETH at 1 nanoETH. The example budget of 0.02 ETH is therefore usually too low for reports. When settling, the bot lowers its fee cap to fit the budget. If the base fee rises beyond that, it waits, does no other work in that pool, and someone else may settle first.
- **Report funding.** The report locks WETH and REP of equal value until it settles. Both must already be in the wallet, because the bot does not wrap ETH. The bot approves the price feed for at most `maximumReportCollateral` and the matching REP. Locked funding counts toward the principal limits.
- **Disputes.** Anyone can dispute the price by replacing the report. If the price is wrong, the bot can lose part of its funding. If the final price leaves the dispute tolerance around the proposed price, the takeover does not run.
- **Failed takeovers.** The report's own gas and settlement cost are spent even if the attached takeover fails. The bot opens at most one report per pool per day, which limits repeated losses.

The bot completes one step per cycle: price feed approvals, the ledger approval and REP deposit, then the report. It checks every limit before the first step. If the signer already has a position in the pool, the ledger adds the deposit to that position, and it stays there until the operator withdraws it. Otherwise, if the report stops being worthwhile after the deposit, the REP stays in the ledger for up to a day in case it becomes worthwhile again. The bot then returns it to the wallet. If a report was opened but its takeover failed, the bot returns the REP without waiting. The feed handles [one report at a time](../../docs/reference/open-oracle.html#rolling-dispute-exclusivity). While anyone’s report is pending, the bot opens none, and it does not settle or recover reports from other sponsors. Repeated disputes, or a settled report nobody completes, can therefore hold the bot back.

Settled funding returns to the signer's OpenOracle balance. The bot withdraws WETH, REP and ETH from that balance, one token per cycle, when the amount is worth more than one gas budget plus `minimumNetRewardEth`. This includes any other funds the signer holds there in those tokens.

The RPC provider must support `eth_call` time overrides. In a dry run with a signer, the bot logs the report it would open. In either mode it logs why it skipped a report.

## Independent market consensus

See the [shared consensus guide](../README.md#independent-market-consensus) for source formats, agreement rules, and shared keys.

**Where the settings live.** Put root REP sources in `centralizedMarkets` with `assetSymbol: "REP"`, using only exchange books that settle the selected network's genesis REP. On mainnet that is the Augur fork child token, not REPv2 (see [centralized exchange sources](../README.md#centralized-exchange-sources)). The root asset address and chain come from the selected network's deployment manifest; saved settings omit those two fields and cannot override them. Put child REP configurations in `childMarketConfigurations`, including each child's exact `assetAddress`, `assetChainId`, and `assetSymbol: "REP"`. Child assets must match the selected chain and the discovered universe REP, and each child stays fail-closed until its own market history is reliable.

**What the guard gates.** The guarded estimate never replaces the coordinator price in protocol arithmetic. In required mode, price-dependent security pool takeovers recheck evidence age after preparation and immediately before persisting each signed intent, including after approvals or funding transactions. Transaction recovery and price-independent earnings claims continue, because they do not rely on a REP market price. In advisory mode, healthy independent evidence can still reject an outlying coordinator price.

**DEX sources.** The liquidator's DEX group consists only of the explicit constant-product pairs in `venueConsensus.dexSources`. The arbitrager dynamically observes authenticated V2, V3, and V4 deployments, but the liquidator has no configurable V3 or V4 source format.

Configured sources and their liquidity are shown in the dashboard. Operators can add or remove CCXT exchanges from the market-configuration editor without any exchange adapter being hard-coded by the bot.

The source-admission table explains whether each configured source is admitted or excluded and shows the current exclusion reason. **Test saved sources** runs a fresh read-only probe without changing configuration. The same probe is available for deployment smoke checks while the bot is running:

```bash
bun run smoke:markets -- http://127.0.0.1:4183
```

For a password-protected dashboard, set `ZOLTAR_BOT_DASHBOARD_PASSWORD` to the dashboard password in the command's environment; the check then sends the same Basic credentials as the browser. It exits unsuccessfully if any configured source cannot produce a usable observation and exercises the saved CCXT adapters, RPC connection, chain, pair addresses, and WETH deployment.

Run that smoke check before enabling execution and after changing an adapter.

## Strategy controls

The Settings form saves `securityPoolPolicy` including the takeover income horizon, together with the gas ceiling and wallet REP reserve. Principal and commitment caps are acquisition limits; lowering them does not withdraw existing capital or change its on-chain health target. Disable **Funded takeovers and earnings claims** to stop new automated security pool transactions. Pending signed intents still require transaction recovery.

## Configuration keys

The operator file is `version: 2`. A key is required unless the Default column gives a value; the Example column shows `config/operator.example.json`. Amounts are decimal strings in 18-decimal ETH or REP units, and settings keys ending in `Bps` are JSON numbers; instruction `targetHealthFactorBps` is a decimal string. `connectivity`, `submission`, and `centralizedMarkets` use the [shared sections](../README.md#shared-configuration-sections) and the shared [`centralizedMarkets` keys](../README.md#centralizedmarkets-keys).

### Top level

| Key | Type | Range | Default | Example | Effect |
| --- | --- | --- | --- | --- | --- |
| `version` | number | `2` | required | `2` | File format version. |
| `paused` | boolean | — | required | `true` | Stops automatic execution. |
| `privateKey` | string or `null` | 32-byte `0x` hex | required | `null` | Saved signer; `null` when none is remembered. |
| `network` | object | `name` is `mainnet` or `sepolia`, with its matching `chainId` and an `explorerUrl` | the mainnet preset | absent | Written by **Chain and RPC connectivity**. |
| `networkConfigured` | boolean | — | `true` when `connectivity` is present | absent | An unconfigured file must be paused and dry-run. |
| `connectivity` | object | [shared](../README.md#connectivity) | absent until saved | absent | RPC endpoints and the agreement requirement. |
| `approvedUniverses` | string array | decimal universe ids below 2^248 | required | `[]` | The operator's truth policy. |
| `selectedSecurityPools` | array | up to 16 address/universe pairs | `[]` | `[]` | Security pools the bot monitors. |
| `securityPoolPolicy` | object | see [Security pool operation](#security-pool-operation) | conservative defaults | the defaults | Security pool acquisition and scanning limits. |
| `centralizedMarkets` | object | [shared](../README.md#centralizedmarkets-keys) | required | no sources | Root REP market policy. |
| `childMarketConfigurations` | array | each entry uses the shared keys plus `assetAddress` and `assetChainId` | `[]` | `[]` | Child-universe REP market policies. |
| `submission` | object | [shared](../README.md#submission) | required | public | Delivery mode and relays. |

### `runtime`

| Key | Type | Range | Default | Example | Effect |
| --- | --- | --- | --- | --- | --- |
| `execute` | boolean | — | required | `false` | Startup execution mode; `false` is dry-run. |
| `once` | boolean | — | required | `false` | Runs one cycle and exits. It exits with an error when the chain and RPC endpoints are not saved, and exits successfully after reporting an undeployed system. |
| `ui` | boolean | — | required | `true` | Serves the dashboard. |
| `uiHost` | string | `127.0.0.1` or `0.0.0.0` | required | `127.0.0.1` | Dashboard bind address. See [dashboard access](../README.md#dashboard-access). |
| `uiPort` | number | 1–65,535 | required | `4183` | Dashboard port. |
| `pollMilliseconds` | number | 1,000–3,600,000 | required | `12000` | Main loop interval. |
| `stateFile` | path | — | required | `.state/operator-state.json` | Durable transaction intent, outcomes, and activity journal. |

### `strategy`

Both keys are required. Security pool amounts and limits are documented under [Security pool operation](#security-pool-operation).

| Key | Type | Example | Effect |
| --- | --- | --- | --- |
| `maximumGasCostEth` | Non-negative decimal string | `"0.02"` | Caps the padded EIP-1559 gas budget for each automated transaction. |
| `walletReserveRep` | Non-negative decimal string | `"100"` | REP retained outside the security pool when funding a takeover. |

## Execution lifecycle

Each cycle authenticates selected security pool state, advances bounded position and auction-bid discovery, and evaluates funded takeovers and earnings claims. Execution rechecks the selected target, receiver, price evidence, exposure, and wallet reserves. Funding and approvals are separate transactions followed by fresh checks before takeover. Explicit one-shot instructions support auction bids, activation/refunds, own capital management, and fork choices; the bot never chooses a bid price or truth branch itself.

The bot syncs each signed intent to `runtime.stateFile` before submitting it and restores the activity journal on restart.

- **Waiting for evidence:** Recovery quorum-checks receipts and nonce state. A lagging reader leaves the receipt pending. The bot does not rebroadcast ambiguous price-dependent intents using stale evidence.
- **Replacing an expired intent:** After the saved submission ceiling plus twelve blocks, the bot can recover a receipt-less intent with an unconsumed nonce by signing a zero-value self-transfer at that nonce. It persists both transactions before broadcasting the cancellation publicly within the gas cap. If fees exceed the cap it waits. Relay expiry alone does not invalidate the signed transaction. The original intent stays in the journal until it or the cancellation has a quorum-confirmed finalized receipt.
- **Handling failures:** Transport failures enter `connectivity-degraded` and retry with bounded backoff. Contradictory nonce or execution evidence pauses automatic execution and requires operator review.

For a replaced or canceled public intent, pause the bot and use **Transaction recovery** to enter the finalized replacement hash. The replacement must have the same sender and nonce, quorum-confirmed receipt evidence, a canonical receipt block, and twelve confirmations. Successful reconciliation is recorded in the durable activity journal. There is deliberately no unsafe “forget transaction” action.

## Development

`bun run check` runs typecheck, lint, tests, and the format check. The individual steps are `bun run typecheck`, `bun run lint`, `bun run test`, and `bun run format:check`.

`bun run ui:fixture` serves the dashboard against fixture data without a chain or key, on port `4183` unless `DASHBOARD_FIXTURE_PORT` is set.

The reusable Ethereum, connectivity, quorum, block synchronization, signer gate, retry, and transaction-submission primitives live in `../shared`.

## Upgrading

The operator file must use `version: 2`. Deployment addresses come from the selected network's manifest. Removed standalone-pool settings (`selectedPools`, `desiredPools`, `deployment`, and the former standalone-pool `strategy` keys) are ignored and disappear on the next save. Any other unknown key at the top level or in `runtime`, `strategy`, or `securityPoolPolicy` is rejected at startup, so a misspelled optional key cannot silently take its default; configure `selectedSecurityPools` and `securityPoolPolicy` explicitly before enabling security pool automation. Keep the durable state file and chain profiles so managed exposure and pending transactions remain recoverable.

## Explicit security pool instructions

Set `securityPoolInstructions` in the operator configuration while paused, then restart the bot to load the file. Each instruction needs a unique `id`, the security pool address, and the source `universeId`. Enter token amounts as decimal strings in REP or WETH. The liquidator verifies WETH collateral before acting. IDs, lot counts and basis points are integers. Instructions run only in execution mode for selected security pools and approved universes. Configure them when their on-chain prerequisites are ready; failed preflight or authentication follows the normal operator error handling.

```json
{
  "securityPoolInstructions": [
    {
      "id": "child-7-bid-1",
      "securityPool": "0x1111111111111111111111111111111111111111",
      "universeId": "7",
      "action": "auction-bid",
      "lots": "2",
      "minimumRepPerLot": "5",
      "maximumCollateral": "0.1"
    }
  ]
}
```

The example address and terms are placeholders. A bid must satisfy the auction’s lot size, REP grid, highest allowed REP per lot, wallet reserve and configured principal/commitment caps. The bot permanently skips a bid whose `minimumRepPerLot` is above the auction’s highest allowed REP per lot. Neither the auction nor the bot checks the REP price for a bid, so compare `minimumRepPerLot` with the market yourself. A low bid can win lots with [little REP behind them](../../docs/explanation/collateral-repair-auctions.html#thin-winners), so plan the REP you may have to add. Exposure budgeting reserves the entire possible inventory award, not merely the minimum bid REP. REP that the auction does not sell goes to the owners who chose the branch. A winning bid gets no share of it for its lots. Pending-bid exposure can therefore make subsequent bids conservatively ineligible.

| Action | Additional fields | Effect |
| --- | --- | --- |
| `auction-bid` | `lots`, `minimumRepPerLot`, `maximumCollateral` | Submit one bounded collateral bid |
| `auction-claim` | `bidIds` (1–64 decimal strings) | Claim the signer’s listed bids in one transaction: winning lots join its capital account, and losing bids stop counting as unclaimed |
| `auction-refund` | `bidId` | Claim eligible unused collateral, including credited refunds |
| `capital-deposit` | `amountRep`, `targetHealthFactorBps` | Approve exact REP to the underwriter ledger, then deposit and set the health target after a fresh check |
| `capital-health` | `targetHealthFactorBps` | Change the signer’s health target |
| `capital-reduce` | `targetCommitmentCollateral` | To reduce a commitment from 100 WETH to 70 WETH, enter `"70"`. The reduction queue still applies. |
| `capital-withdraw` | `amountRep` | Withdraw currently available principal to the signer |
| `capital-earnings` | none | Collect the signer’s earnings |
| `fork-choice` | `outcome` | Record the signer’s irreversible choice |

Winning auction lots belong to the signer’s own capital account; no contract is deployed per bid. Use `auction-claim` to claim a bid. A keeper takeover of a winning bid also claims that bid first. Distressed lots stay separate if the bidder has an existing position. On a direct repeat claim, the bidder can adopt those lots if the original position closed, or merge them if the combined position meets the required target at a fresh price. After a fork, the bidder’s own claim merges them without that check. Until claimed, winning lots are not part of the account’s capital view, so exposure accounting adds them per bid. The merged position keeps the account’s health target. The auction does not check that the won REP backs the new commitment, so claim promptly and add REP with `capital-deposit` if the position is short, before the branch accepts its first price report. Use a separate signer to keep auction lots apart from an existing position. There is no per-signer bid limit.

Prepare the child underwriter ledger in the Statoblast interface, then select and approve that child before recording a fork choice. The contract refuses a choice while any of the signer’s repair auction bids in that universe is unclaimed, so `fork-choice` first submits a claim of the signer’s claimable bids (at most 64 per transaction) and records the choice on a later cycle; it waits while a bid cannot be claimed yet. Existing choice deadlines still apply.

Completed instruction IDs and their exact terms are persisted with finalized receipts. A restart does not resubmit a completed bid. Reverted instructions are consumed too; inspect the failure and use a new ID for an intentional retry. An instruction that cannot run this cycle, for example because its gas exceeds the budget or its pricing or reserve checks fail, stays queued and is retried next cycle; later instructions and automatic takeovers still run. Keep the durable state file. Do not edit or reuse a completed ID with different terms, or run another process with the same signer. At most one instruction, approval, takeover, claim, or unused-funding withdrawal is submitted per cycle.


## One-shot settlement finalizer

Run `bun src/cli/finalize-settlement.ts --help` for the separate security pool settlement utility. It scans unreserved claims of final questions once, including those in underfunded universes, and prints candidates. Each finalized claim stops being a candidate. Without a private key it does not submit transactions; it does not load the operator file or run the liquidator strategy.

| Variable | Meaning |
| --- | --- |
| `SETTLEMENT_RPC_URL` | Single read and public submission RPC URL. |
| `SETTLEMENT_CHAIN_ID` | Expected positive integer chain ID; the RPC must match it. |
| `SETTLEMENT_SECURITY_POOL` | Security pool to scan. |
| `SETTLEMENT_MINIMUM_COLLATERAL` | Minimum question collateral in whole-token notation, such as `1.5` for 1.5 USDC. |
| `SETTLEMENT_PRIVATE_KEY` | Optional dedicated signing key; omitting it keeps the run read-only. |
| `SETTLEMENT_MAX_TRANSACTIONS` | Positive integer submission limit per run when signing. |
| `SETTLEMENT_MAX_GAS` | Maximum gas limit per transaction when signing. |
| `SETTLEMENT_MAX_GAS_PRICE_NANOETH` | Maximum legacy gas price in nanoETH when signing. |

The signing path rereads each candidate, rejects a signer with a pending nonce, and waits for each successful receipt. It pads the estimate by 20%, rounded up, without the liquidator’s checkpoint reserve or additional 10,000 gas. It uses a legacy `gasPrice` transaction, rather than the main operator’s fee-cap signer, and has no operator journal or shared signer lock. Run only one instance per dedicated signer.
