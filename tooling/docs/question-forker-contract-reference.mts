import type { ContractReference } from './contract-reference-metadata.mts'
export const questionForkerContractReference: ContractReference = {
	compiledAbiFingerprint: 'dabd5e0f11cdf6727fae111872d18160ec64f2df0708e407235491d3749f2216',
	name: 'QuestionForker',
	moduleSections: [
		{
			title: 'Branch choices',
			paragraphs: [
				'The [fork coordinator](solidity/contracts/statoblast/securityPool/fork/SecurityPoolForkCoordinator.sol) handles branch choices. Its `choose(source, outcome, expectedRep, expectedCommitment, deadline)` exports the caller’s pledged position once. Both amounts must match the capital lens’s `ownerState`. Inclusion must be no later than the caller’s deadline and strictly before the [branch-choice cutoff](./glossary.html#branch-choice-cutoff). `getForkChoiceDeadline` returns zero before the source forks or while a child source is inactive.',
				'Idle principal and past earnings remain in the parent. The exported position retains its [reduction request](./glossary.html#commitment-reduction) and place in the queue.',
				'For source cash C and pledged REP R, REP S that chose any branch, REP r and commitment k that chose this branch, and multiplier M, the branch carries `max(⌊C × r / R⌋, min(⌊C × r / S⌋, ⌊k × M × 0.6⌋))`. The owners who chose a branch therefore also carry the cash of owners who chose none, up to 60% of the REP value the multiplier requires behind their commitment. `CARRIED_COLLATERAL_LIMIT_BPS` is that 60%. The remaining cash stays locked in settlement permanently and no call withdraws it. `branches(child).collateralFromParent` returns the carried cash. It is a projection until choices close, then final. `forks(source).chosenPledgedAttoRep` returns S.',
			],
		},
		{
			title: 'Branch activation',
			paragraphs: [
				'`prepareBranch`, `choose` and `startBranch` can freeze the source and create the child contracts. Anyone may call `prepareSourceMigration` after the freeze to reserve admission backing. Preparation never extends a deadline.',
				'`startBranch` migrates pledged REP once per branch. If the branch is short of collateral, it also opens the [repair auction](#repair-auctions) for REP of owners who did not choose the branch. `activateBranch` can also trigger the start.',
				'One week after choices close, finalization can install funded winning commitments and activate the branch with assigned cash plus auction proceeds. No step before activation reads a price, and the branch accepts its [first price report](./open-oracle.html#security-pool-preparation-reports) only afterward. A shortfall blocks new minting and ordinary holding fees. Protected final claims retain their source collateral.',
			],
		},
		{
			title: 'Repair auctions',
			paragraphs: [
				'The coordinator creates one [SecurityPoolRepairAuction](solidity/contracts/statoblast/securityPool/repair/SecurityPoolRepairAuction.sol) per eligible branch when the branch starts. Bidding is open from that call until `closesAt()`, one week after choices close. No price is read at any point.',
				'The sale `inventoryAttoRep()` is part or all of the REP R pledged by owners who did not choose the branch: `⌊R × min(1, 2 × max(S / D, C / K))⌋`, where S is the shortfall, C the minimum commitment, K the commitment that did not choose the branch, and D the claims that K backed, which is K’s part of the parent’s claims. No auction opens if the branch has no shortfall, or if this sale is below one step of the REP grid `M / gcd(M, 10000)`, where M is the security multiplier in basis points.',
				'For shortfall S, minimum commitment C, inventory I and REP grid g, the auction first takes `N = max(1, min(⌊S / C⌋, ⌊I / 100g⌋))`. `lotRawCollateral` is `max(C, ⌈S / N⌉)` and `targetLots` is S divided by that lot, rounded up. `maximumBidAttoRepPerLot` is `I / targetLots` rounded down to the grid.',
				'The bidder approves the auction for collateral. `submitBid(lots, minimumAttoRepPerLot, maximumCash, deadline)` caps the payment and time. This minimum is the bid’s ask. It must be a positive multiple of the grid and at most the maximum. There is no other lower limit, so [winning lots can be thinly backed](../explanation/collateral-repair-auctions.html#thin-winners). A native fork of the child does not cancel the sale. [I-AUCTION-PRICE-INDEPENDENCE](./invariants.html#i-auction-price-independence) states what the auction may not read.',
			],
		},
		{
			title: 'Clearing and refunds',
			paragraphs: [
				'The auction ranks lower asks first and breaks ties by submission order. For target T and book demand D in lots, `F = min(T, D)` lots win. Each receives q attoREP, the ask of the last winning lot, so q is the highest winning ask. At most one bid fills partially. At activation the coordinator transfers the sold REP and the [leftover REP](./glossary.html#leftover-rep) to the child’s [underwriter ledger](./contracts/securitypoolfactory.html#provider-capital). It burns the leftover only if nobody chose the branch. The auction forwards at most the shortfall and burns excess collateral from lot rounding. If the token refuses that burn, the surplus stays in the auction and nobody can withdraw it.',
				'`bids(bidId)` uses IDs 1 through `bidCount()`. `previewSettlement()` projects the result from current bids until finalization, then returns the recorded outcome. Its `unsoldAttoRep` is the inventory that no bid buys. `maximumAdmissibleBidAttoRepPerLot()` returns zero if no new bid can qualify.',
				'A bid is permanently excluded once the bids ranked ahead of it cover `targetLots`. The auction rejects such new bids. For an existing excluded bid, `earlyRefundRawCollateral` quotes the full refund. Only the bidder can call `refundBid(bidId, recipient)` to recover unused collateral once, either before finalization for an excluded bid or afterward for unfilled lots.',
			],
		},
		{
			title: 'Auction claims',
			paragraphs: [
				'Branch activation installs winning backing and commitment in the child underwriter ledger. Until claimed, winning lots share a position that excludes [free cuts](./contracts/securitypoolfactory.html#liquidation-bounds) and direct takeovers. `repairAuctionPositions(ledger, bidIds)` on the lens reports those lots separately from each owner’s position.',
				'After imports close, a bidder claims with `claimRepairAuctionBids(bidIds)`. Anyone else can claim only losing bids and lots that are not fully backed. Claiming a bidder’s fully backed lots from another account reverts with `Only the bidder can claim fully backed lots`, also through `takeOverRepairAuctionBid`. Before the branch’s first accepted price, all lots count as fully backed. A win normally creates or augments a position. Before a fork a fully backed position pledges the owner’s free REP and emits `FreePrincipalPledged` if any was pledged. A failed claim reverts its batch.',
				'Lots wait separately if the REP of the receiving position does not fully back its commitment at the repair price, even if liquidation has not started. They also wait if they are not fully backed themselves and would join an existing position. This leaves other claims in the batch free to proceed. `isolatedBidPosition(bidId)` identifies the separate position. The capital lens reports the outstanding remainder until a repeat claim settles it.',
				'A repeat claim collects earnings and joins any remainder once both positions are fully backed. While the receiving position is not, the call returns the same separate position. If only the lots are short, the bidder alone can claim again directly to adopt them with their auction intact when the primary position has closed, or to merge them when the combined pledges meet the owner’s target at a fresh price.',
				'After a fork, claims can settle before export even after price expiry. The bidder’s own claim always merges its lots, including lots that wait separately, whatever backs them. Of the winning lots, anyone else can claim only those that are not fully backed. That claim still leaves them separate from an existing position, so it cannot end the fees that a fully backed position still earns. A merge ends the receiving position’s auction (`liquidationStarted` returns 0), including one left open by a funded partial takeover.',
				'`unclaimedAuctionPosition()` reports remaining lots and unallocated fees. Each accrual divides fees among remaining lots at 10¹⁸ precision and carries the remainder forward. A claim pays `⌊filledLots × feesPerLot / 10¹⁸⌋`. Rounding dust remains unallocated. A merge preserves the receiver’s requested reduction.',
			],
		},
	],
	purpose: 'Executes question forks and lazy child question preparation using shared security pool state.',
	readAbiFingerprint: 'acee2c24fd629c8762a52779d723cb1e3cf5a18f509a55abf1bbbb7f9931429e',
	readSurface:
		'`zoltar` identifies the protocol root. `getQuestionOutcome` returns the fixed or finalized question outcome, or None while unresolved; the shared security pool clock protects pre-fork final claims. `getOwnForkAdmissionShortfall` returns the reporter ledger and the REP an own-question fork pulls from its caller.',
	readDeclarations: [
		{
			name: 'getQuestionOutcome',
		},
		{
			name: 'getOwnForkAdmissionShortfall',
		},
	],
	readStorageDeclarations: [
		{
			name: 'zoltar',
		},
	],
	interactionNotes: 'Child question ledgers and their fixed-size reporter snapshots are prepared lazily. See [shared fork accounting](#branch-activation) for capital and reporter migration.',
	securityBoundaryHeading: 'Child-game trust boundary',
	securityBoundary: 'The forker binds Zoltar immutably at deployment. Security pool paths authenticate the source question through its factory namespace and central ledgers before changing capital or installing claims. Fork preparation executes in the forker itself without delegate dispatch.',
	sourcePath: 'solidity/contracts/statoblast/questions/QuestionForker.sol',
	interactions: [
		{
			call: '`materialize(questionLedger, targetUniverse, requireActivation)`',
			caller: 'Anyone',
			effect:
				'Deploys the canonical target question contract when it is absent and activates it. `questionLedger` is any canonical ledger of the question and only names the security pool and question; the target’s parent is derived, never supplied: the ledger of the game whose reporter balances the target inherits, otherwise the ledger in the nearest ancestor universe. With inherited reporting, deploys the continuation game started with the source game’s per-outcome carried totals and balances, activates the question, and resumes reporting from the child branch activation timestamp, all in one call. Without reporter history, activates immediately. Late installation does not postpone finality: the continuation keeps its source game’s start, so its deadline is the inherited reporter and outstanding-share settlement deadline.',
			declarations: [
				{
					name: 'materialize',
				},
			],
			preconditions:
				'Canonical question ledger (`Question ledger is not canonical`); the target universe\u2019s REP token exists, deployed by `Zoltar.ensureChild` (`Native child not deployed`); the security pool readies the target branch, which must descend from its origin; the question was not final in the source universe (`Question finalized in source universe`); a child the call deploys or finds must come from the same factory (`Child pool is not from the source factory`). A target whose native universe has already forked can activate only a protected final reporter or trader claim owned by that universe; otherwise the call leaves the prepared, forked ledger for share migration, or reverts when `requireActivation` is set. Already operational targets return without duplicate installation.',
			signals:
				'When the target is new, in emitted order: `SharedPriceFeedRegistered` when the branch feed is new, then `DeployQuestionLedger` from the factory, then `SystemStateSet` with PoolForked from the child\u2019s settlement initialization when the target universe has already forked. Game continuation and resume events follow when a reporter game is installed.',
		},
		{
			call: '`prepare(questionLedger, targetUniverse)`',
			caller: 'Anyone',
			effect: 'Deploys the canonical target question contract in an already forked universe without activating it or installing a continuation game, so its shares can migrate. Repeating the call returns the existing contract.',
			declarations: [
				{
					name: 'prepare',
				},
			],
			preconditions: 'The target universe has forked (`Only a forked universe prepares without activation`); otherwise the same canonical-ledger, target-branch, source-finality and factory checks as `materialize`. A live universe has no prepare-only state: `materialize` activates the question there in the same call.',
			signals: 'When the target is new, in emitted order: `SharedPriceFeedRegistered` when the branch feed is new, then `DeployQuestionLedger` from the factory, then `SystemStateSet` with PoolForked from the child\u2019s settlement initialization.',
		},
		{
			call: '`initiateQuestionLedgerFork(questionLedger)`',
			caller: 'Anyone',
			effect: 'Marks the unresolved question forked and freezes its shared ledgers.',
			declarations: [
				{
					name: 'initiateQuestionLedgerFork',
				},
			],
			preconditions: 'The universe has forked and the question was not final before that fork.',
			signals: 'Shared fork, question deployment and reporting continuation events as applicable.',
		},
		{
			call: '`forkZoltarWithOwnEscalationGame(questionLedger)`',
			caller: 'Anyone',
			effect:
				'Uses this question\u2019s reporter custody to pay native fork admission and freezes its security pool. A game fixes its non-decision threshold when it opens, but the genesis fork threshold follows the live external supply until the first fork, so the escrow can fall short. The caller then pays the shortfall from REP approved to the reporter ledger. That REP joins the question\u2019s escrow with no separate claim.',
			declarations: [
				{
					name: 'forkZoltarWithOwnEscalationGame',
				},
			],
			preconditions: 'Canonical reporter question has non-decision and no inherited fixed outcome (`Forked`); the caller has approved the reporter ledger for any shortfall `getOwnForkAdmissionShortfall` reports; universe is not already forked.',
			signals: 'Shared fork, question deployment and reporting continuation events as applicable.',
		},
	],
}
