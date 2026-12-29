import type { ContractReference } from './contract-reference-metadata.mts'
export const questionForkerContractReference: ContractReference = {
	compiledAbiFingerprint: 'dabd5e0f11cdf6727fae111872d18160ec64f2df0708e407235491d3749f2216',
	name: 'QuestionForker',
	moduleSections: [
		{
			title: 'Branch choices',
			paragraphs: [
				'The [fork coordinator](solidity/contracts/statoblast/securityPool/fork/SecurityPoolForkCoordinator.sol) handles branch choices. Its `choose(source, outcome, expectedRep, expectedCommitment, deadline)` exports the caller’s pledged position once. Both amounts must match the capital lens’s `ownerState`. Inclusion must be no later than the caller’s deadline and strictly before the [branch-choice cutoff](./glossary.html#branch-choice-cutoff). `getForkChoiceDeadline` returns zero before the source forks or while a child source is inactive.',
				'Idle principal and past earnings remain in the parent. The exported position retains its [reduction request](./glossary.html#commitment-reduction) and place in the queue. REP beyond what backs the commitment does not increase the branch’s cash allocation.',
				'Backed commitment is the part the position’s REP backs at the last accepted [conservative price](../explanation/statoblast.html#rep-price-validity), even after that price expires. Without an accepted price, all commitment counts as backed. For source cash C, commitment K and backed commitment B, owners with commitment k and backed commitment b have this own share of the cash: `⌊C × k / K⌋` if `K ≤ C`, `⌊C × b / B⌋` if `B ≥ C`, and `b + ⌊(C − B) × (k − b) / (K − B)⌋` otherwise. `forks(source)` returns the frozen total `backedCommitment` and the `chosenBackedCommitment` so far. B is the larger of the two, because auction lots claimed after the freeze can join a position with spare REP.',
				'Let s be the own share of the owners who chose a branch, and S the own share of all owners who chose any branch. The branch carries `max(s, min(⌊C × s / S⌋, L))`, so its owners also carry the cash of owners who chose no branch, up to the limit L. If S is zero, whole commitment, backed or not, replaces the own shares in `C × s / S`. For multiplier M, branch commitment k, its backed part b and commitment N of all owners who chose, L is `max(⌊b × M × 0.6⌋, min(⌊k × M × 0.6⌋, ⌊C × k / N⌋))`. For backed commitment, L is 60% of the REP value the multiplier requires behind it. `CARRIED_COLLATERAL_LIMIT_BPS` is that 60%. Unbacked commitment raises L only up to `⌊C × k / N⌋`. The own share s can exceed L.',
				'The remaining cash stays locked in settlement permanently and no call withdraws it. `branches(child).parentCash` returns the carried cash. `lockedForkCash(source)` returns the locked cash, including rounding. Both are projections until choices close, then final.',
			],
		},
		{
			title: 'Branch activation',
			paragraphs: [
				'`prepareBranch`, `choose` and `startBranch` can freeze the source and create the child contracts. Anyone may call `prepareSourceMigration` after the freeze to reserve admission backing. Preparation never extends a deadline.',
				'`startBranch` migrates pledged REP once per branch. Unchosen backing supplies the [repair auction](#repair-auctions). If there are no live claims or no shortfall, branch start burns that inventory instead. `activateBranch` can also trigger the start.',
				'One week after choices close, finalization can install funded winning commitments and activate the branch with assigned cash plus auction proceeds. Missing or stale prices do not prevent activation. A shortfall blocks new minting and ordinary holding fees. Protected final claims retain their source collateral.',
			],
		},
		{
			title: 'Repair auctions',
			paragraphs: [
				'The coordinator creates one [SecurityPoolRepairAuction](solidity/contracts/statoblast/securityPool/repair/SecurityPoolRepairAuction.sol) per eligible branch. For shortfall S and minimum commitment C, the initial lot size is `⌈S / ⌊S / C⌋⌉` in raw collateral units, or a single lot of C when S is below C. The auction burns the collateral it raises above S. Opening can enlarge lots so that all rounding together, to whole attoREP and to the REP grid, adds less than 1% to the exact backing unless a single lot is necessary. `lotRawCollateral` and `targetLots` give the final terms.',
				'Opening requires a fresh funded price, enough inventory for one lot and at least one day before closing. The bidder approves the auction for collateral. `submitBid(lots, minimumAttoRepPerLot, maximumCash, deadline)` caps the payment and time. The bid minimum must be positive, fit the inventory and align to the REP grid `M / gcd(M, 10000)`, where M is the security multiplier in basis points.',
				'The closing quote must have become eligible in the final day, been settled and accepted before the close, and still cover pool exposure and auction REP inventory. Otherwise the sale cancels. A native child fork alone does not cancel it. [I-CLOSING-QUOTE](./invariants.html#i-closing-quote) specifies the price checks.',
			],
		},
		{
			title: 'Clearing and refunds',
			paragraphs: [
				'The auction ranks lower limits first and breaks ties by submission order. For inventory I, closing backing floor f rounded up to the grid and marginal minimum m, the uniform REP price per lot is `q = max(m, f)`. The largest prefix of F lots satisfying `F × q ≤ I` wins, capped by the target. At most one bid fills partially. The coordinator credits sold REP and burns the rest. The auction forwards at most the shortfall and burns excess collateral from lot rounding.',
				'`bids(bidId)` uses IDs 1 through `bidCount()`. `previewSettlement()` projects the result from current bids and the latest accepted quote until finalization, then returns the recorded outcome. `maximumAdmissibleBidAttoRepPerLot()` returns zero if no new bid can qualify.',
				'A bid at limit p is permanently excluded if earlier-ranked demand in lots reaches `min(targetLots, ⌊I / p⌋)`. The auction rejects such new bids. For an existing excluded bid, `earlyRefundRawCollateral` quotes the full refund. Only the bidder can call `refundBid(bidId, recipient)` to recover unused collateral once, either before finalization for an excluded bid or afterward for unfilled lots.',
			],
		},
		{
			title: 'Auction claims',
			paragraphs: [
				'Branch activation installs winning backing and commitment in the child underwriter ledger. Until claimed, winning lots share a position that excludes [free cuts](./contracts/securitypoolfactory.html#liquidation-bounds) and direct takeovers. `repairAuctionPositions(ledger, bidIds)` on the lens reports those lots separately from each owner’s position.',
				'After imports close, anyone may call `claimRepairAuctionBids(bidIds)`. A win normally creates or augments a position. Before a fork a fully backed position pledges the owner’s free REP and emits `FreePrincipalPledged` if any was pledged. A failed claim reverts its batch.',
				'Before a fork, lots wait separately if the REP of the receiving position does not fully back its commitment at the repair price, even if liquidation has not started. They also wait if they are not fully backed themselves and would join an existing position. This leaves other claims in the batch free to proceed. `isolatedBidPosition(bidId)` identifies the separate position. The capital lens reports the outstanding remainder until a repeat claim settles it.',
				'A repeat claim collects earnings and joins any remainder once both positions are fully backed. While the receiving position is not, the call returns the same separate position. If only the lots are short, the bidder alone can claim again directly to adopt them with their auction intact when the primary position has closed, or to merge them when the combined pledges meet the owner’s target at a fresh price.',
				'After a fork, claims can settle before export even after price expiry. A merge ends the receiving position’s auction (`liquidationStarted` returns 0), including one left open by a funded partial takeover.',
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
