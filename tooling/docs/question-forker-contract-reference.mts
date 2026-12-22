import type { ContractReference } from './contract-reference-metadata.mts'
export const questionForkerContractReference: ContractReference = {
	compiledAbiFingerprint: 'dabd5e0f11cdf6727fae111872d18160ec64f2df0708e407235491d3749f2216',
	name: 'QuestionForker',
	moduleSections: [
		{
			title: 'Branch choices',
			paragraphs: [
				'The [fork coordinator](solidity/contracts/statoblast/securityPool/fork/SecurityPoolForkCoordinator.sol) handles branch choices. Its `choose(source, outcome, expectedRep, expectedCommitment, deadline)` exports the caller’s pledged position once. Both amounts must match the capital lens’s `ownerState`. Inclusion must be no later than the caller’s deadline and strictly before the [branch-choice cutoff](./glossary.html#branch-choice-cutoff). `getForkChoiceDeadline` returns zero before the source forks or while a child source is inactive.',
				'Idle principal and past earnings remain in the parent. The exported position retains its reduction request. Extra REP does not increase the branch’s cash allocation.',
				'The split of source cash C is final when pricing closes, one week after choices close. K is all commitment at the fork, S the commitment that chose any branch, k the branch’s commitment and M the security multiplier. `branches(child).parentCash` and `getBranchStatus(child).parentCash` return the branch’s share, as a projection until then. Every division rounds down.',
				'If the [ForkBranchOracle](./contracts/forkbranchoracle.html) confirmed no branch, a branch’s own share is `o = ⌊C × k / K⌋`. When o exceeds k, the excess counts only as far as `max(0, k − 4 × (S − k)) / k`: `o = k + ⌊(o − k) × max(0, k − 4 × (S − k)) / k⌋`. The branch carries `u = min(⌊C × k / S⌋, max(o, ⌊k × M × 0.6⌋))`. The commitment that chose a branch therefore also carries the cash of commitment that chose none, up to 60% of the REP value the multiplier requires behind it.',
				'If the oracle confirmed branch w with commitment `k_w`, that branch carries `min(C, max(u_w, ⌊M × k_w⌋))`. With `O = S − k_w`, every other branch carries the smaller of `⌊u × max(0, O − 4 × k_w) / O⌋` and `⌊(C − carried_w) × k / O⌋`. Other branches therefore carry nothing once a fifth of the chosen commitment is on the confirmed branch. If nobody chose the confirmed branch, it carries nothing and the others carry u.',
				'No call withdraws the source’s live-claim cash that no branch carried. It stays locked in settlement permanently.',
			],
		},
		{
			title: 'Branch activation',
			paragraphs: [
				'`prepareBranch` and `choose` can freeze the source and create the child contracts. Anyone may call `prepareSourceMigration` after the freeze to reserve admission backing. Preparation never extends a deadline. `getForkChoiceDeadline`, `getForkPricingDeadline` and `getForkSchedule` return the source’s deadlines. `ForkPhase` runs through `Choosing`, `Pricing`, `Recapitalizing` and `Finalizable`.',
				'`startBranch` requires closed pricing (`Fork branch pricing still open`). It migrates pledged REP once per branch and opens the branch’s own [price reports](./open-oracle.html#security-pool-preparation-reports). Unchosen backing supplies the [repair auction](#repair-auctions). If there are no live claims or no shortfall, branch start burns that inventory instead. `activateBranch` can also trigger the start.',
				'One week after pricing closes, finalization can install funded winning commitments and activate the branch with assigned cash plus auction proceeds. Missing or stale prices do not prevent activation. A shortfall blocks new minting and ordinary holding fees. Protected final claims retain their source collateral.',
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
				'Branch activation installs winning backing and commitment in the child underwriter ledger. Until claimed, winning lots share one position that earns fees and cannot be reduced. `repairAuctionPositions(ledger, bidIds)` on the lens reports those lots separately from each owner’s position.',
				'After imports close, anyone may call `claimRepairAuctionBids(bidIds)`, which returns the owners’ position ids and emits `RepairAuctionBidClaimed`. Each winning bid joins the bidder’s position, or opens one. In an unforked universe it also pledges the owner’s free REP and emits `FreePrincipalPledged` if any was pledged. A failed claim reverts its batch. Owners must claim before exporting a position to a branch (`Claim repair auction bids before choosing`).',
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
