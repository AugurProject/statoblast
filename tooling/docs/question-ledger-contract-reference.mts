import type { ContractReference } from './contract-reference-metadata.mts'
export const questionLedgerContractReference: ContractReference = {
	compiledAbiFingerprint: '2935dfa2ac477520df30c16966dd96171136bb0a8046de93b0e32fc538a32aa5',
	name: 'QuestionLedger',
	moduleSections: [
		{
			title: 'Settlement accounting',
			paragraphs: [
				'The pool’s [settlement module](solidity/contracts/statoblast/securityPool/settlement/SecurityPoolCollateralCustody.sol) holds collateral across questions. Its `claimLedger()` getter returns the pool’s [claim ledger](solidity/contracts/statoblast/securityPool/settlement/SecurityPoolClaimLedger.sol). Call `collateralStateIds(universeId)` on the settlement module to find the universe’s `collateralStateId`. Zero means no record exists. Read the `UniverseCollateralState` fields with `collateralStates(collateralStateId)` on the ledger.',
				'The buyer approves the settlement module for purchase cash plus the fee quoted by `purchaseQuote`. The call enforces the buyer’s fee cap and pulls only the actual amount. Redeeming complete sets releases backing demand without refunding the purchase fee.',
				'Purchases require a ready branch, a fully funded universe with at least 100 REP of theoretical supply and an accepted price, which may have expired. Below that supply, `availableMintCapacity` returns zero even if the pool has spare commitments. In pools with a positive annual rate, the resulting question must support a holding-fee stream after rounding and reserving the resolution fee. Otherwise `purchaseQuote` reverts. Use `purchasePreview` to read the upfront fee, estimated resolution fee and whether the holding-fee budget permits this purchase. The underwriter ledger’s `remainingActiveCapacity()` reports the excess of [backing eligible for new demand](../reference/contracts/securitypoolfactory.html#purchase-capacity) over existing demand, floored at zero. It returns zero before the first accepted price. Settlement caps that amount further so that both cash and claim units stay below 2¹²⁸. Pending reports do not affect capacity.',
				'The claim ledger starts with 10⁹ claim units per raw collateral unit. Later purchases use the current net cash value per unit. For a question with existing supply, the ledger rounds shares down and the claim units credited for those shares up. [I-SHARE-ROUNDING](./invariants.html#i-share-rounding) bounds the resulting change in value.',
				'In a fully funded universe, the unused fraction of a purchase and rounding residues from partial redemptions or finality reservations accumulate in the internal `feeRemainders` mapping. Each whole raw unit moves from `rawCash` to `escrowedFees`. Residues from runoff, fork sealing and redemption of frozen claims stay in the corresponding universe’s collateral state.',
				'The `wholeUnits` values returned by `question()` and `totals()` are rounded-up weights. `scaledQuestion`, `scaledUnits`, `collateralStates` and `frozenStates` expose full precision. `isCashFunded`, `requiredCash` and `requiredForkCash` determine actual backing. Setting a holding stream rounds its rate up. A partial burn rounds the remaining principal up and rate down until replacement.',
			],
		},
		{
			title: 'Mature claims',
			paragraphs: [
				'Redemption and `SecurityPoolCollateralCustody.finalizeQuestion(universeId, questionId)` first reserve a mature question’s payout, which removes it from underwriting demand. Anyone may finalize. Accepting a price, or a fork child activating with a valid price, first reserves all mature questions in the universe together before measuring the pool’s shortfall. Further demand reductions immediately affect [free cut allowances](./contracts/securitypoolfactory.html#liquidation-bounds). A fully funded universe reserves mature questions at par. Below the inherited funding target, purchases and ordinary holding fees stop, and each reserve takes the current rate. A fork seals mature claims at the source’s current rate.',
				'A reserve keeps the rate it was made at. After activation, only `SecurityPoolCollateralCustody.topUp(universeId, maximumCash)` adds collateral for existing claims in a universe; a later fork’s child can also be funded up to the inherited target. Tokens sent directly to the contracts change neither payouts nor demand. Redeeming or reserving every remaining claim also clears the funding restriction on purchases.',
				'Anyone may call `topUp` while a universe is below its funding target. It reserves all claims already final at the current rate, then collects exactly the remaining deficit from the caller, who must have approved the settlement module. It reverts with `Settlement deficit exceeds maximum` above `maximumCash`, `No settlement deficit` when the universe is fully funded, `Settlement universe forked` after a fork and `Unknown settlement universe` before activation, while the repair auction can still sell. Demand rises by the payment, so the universe needs an accepted price and that much `remainingActiveCapacity()`; otherwise the call reverts with `Healthy commitment insufficient`. The caller receives no claim. [Repair auctions](../explanation/collateral-repair-auctions.html#runoff-top-up) explain when this is worth paying.',
			],
		},
		{
			title: 'Fee custody and vesting',
			paragraphs: [
				'The purchase fee goes directly to the universe’s underwriter ledger. Only settlement can fund the purchase schedule. The first funded reporting schedule with a positive fee request charges the resolution fee once, including across child universes. Runoff defers that charge until a funded schedule. Settlement holds the charged collateral for the underwriter ledger. A question fixed by a fork without its own report pays no resolution fee.',
				'`feeStreams()` exposes purchase schedule 0 and resolution schedule 1. `rewardDuration(kind)` gives the vesting period and `outstandingRawCollateral(kind)` the unreleased balance. `checkpoint()` releases both schedules. Funding in the same second shares an endpoint. Later additions retain their own expiry. Existing schedules stay with the source universe after a fork.',
				'For holding fees and vested purchase and resolution fees, the index measures [backed commitment](./contracts/securitypoolfactory.html#liquidation-bounds) separately in the active batch and each reduction batch. For positive summed batch backing `B` and ledger demand `D`, the index distributes `⌊income × B / max(B, D)⌋` among batches in proportion to their backing. Within a batch, fully backed positions share their portion by commitment. Underbacked positions share theirs by pledged REP adjusted for the security multiplier, rounded down before conversion to collateral. The remainder enters `pendingBurnCash`, as does all income when the batches have no backing. Earlier credits remain claimable.',
			],
		},
	],
	interactionNotes: 'See the [security pool module boundaries](./contracts/securitypoolfactory.html#module-authority) for capital, settlement, and reporter custody.',
	purpose: 'Question ledger for one shared security pool, question and universe. Shares and reporting are question-specific; provider capital, settlement cash and fees are accounted centrally.',
	readAbiFingerprint: '70f777717bb068d0e5aa9118bab5c91eacc44cf44fa155915c7325990c65e7c1',
	readSurface:
		'Read security pool owner positions from the underwriter ledger and question fee streams from the claim ledger. Amounts named `RawCollateral` use raw units of the security pool collateral token; no token metadata is required. Each question ledger is a clone of one shared implementation; its code binds its canonical security pool, parent, share token, price feed, REP token, universe, question and security multiplier, and exposes the security pool as `securityPool`. After the security pool registers the ledger, question storage mirrors settlement cash, share supply and `lastSettlementSecurityPoolTime`, the security pool time of its last checkpoint. Fee stream deadlines use native time; question storage does not enumerate owners. `requireCompleteSetMintOpen` reverts unless the ledger is operational and unforked, the universe has at least 100 REP of [theoretical supply](./glossary.html#theoretical-rep-supply) according to `Zoltar.getUniverseTheoreticalSupplyAttoRep`, reporting has not started, no inherited fork outcome exists and the question has not ended; the security pool calls it before complete-set mint accounting. `additionalMintCapacityRawCollateral` is zero once the question ends, reporting starts or its admission policy rejects it; otherwise it returns available shared capacity, excluding existing question collateral. `attoSharesToRawCollateral` and `rawCollateralToAttoShares` quote central settlement. The collateral quote projects holding fees through the current pool time, including time after price expiry. After the source universe’s collateral state is sealed, active source claims quote zero current collateral; protected claims finalized in that source retain their ordinary quotes. `hasInheritedForkOutcome` means a fork fixed the answer and closed reporting, even before activation. `isEscalationResolved` becomes true only when the ledger is operational and `QuestionForker.getQuestionOutcome` returns a final answer. The claim ledger tracks each question’s fee stream. An unreported question can continue paying fees after its calendar end until reporting starts. `initialReportingResponseWindow` returns the seconds between the first report and ordinary escalation game activation, and can be read before a game exists. Additional validated configuration and accounting getters: `questionId`, `universeId`, `initialEscalationGameDepositAttoRep`, `zoltar`, `parent`, `shareToken`, `repToken`, `priceFeed`, `openOracle`, `escalationGameFactory`, `escalationGame`, `questionData`, `questionForker`, `securityPoolFactory`, `settlementRawCollateral`, `statoblastSecurityMultiplierBps`, `shareTokenSupplyAttoShares`, `lastSettlementSecurityPoolTime`, `systemState`, `securityPool`.',
	securityBoundary:
		'Token accounting relies on [A-EXACT-TRANSFERS](./security-model.html#a-exact-transfers). Timely progress requires [A-SUBMISSION](./security-model.html#a-submission) and [A-INCLUSION](./security-model.html#a-inclusion). For economic safety, evaluate [report accuracy and price movement](./security-model.html#correction-test).',
	readDeclarations: [
		{ name: 'requireCompleteSetMintOpen' },
		{
			name: 'attoSharesToRawCollateral',
		},
		{
			name: 'rawCollateralToAttoShares',
		},
		{
			name: 'additionalMintCapacityRawCollateral',
		},
		{
			name: 'isEscalationResolved',
		},
		{
			name: 'questionId',
		},
		{
			name: 'universeId',
		},
		{
			name: 'parent',
		},
		{
			name: 'shareToken',
		},
		{
			name: 'repToken',
		},
		{
			name: 'priceFeed',
		},
		{
			name: 'statoblastSecurityMultiplierBps',
		},
		{
			name: 'securityPool',
		},
	],
	readStorageDeclarations: [
		{ name: 'hasInheritedForkOutcome' },
		{
			name: 'initialReportingResponseWindow',
		},
		{
			name: 'initialEscalationGameDepositAttoRep',
		},
		{
			name: 'zoltar',
		},
		{
			name: 'openOracle',
		},
		{
			name: 'escalationGameFactory',
		},
		{
			name: 'escalationGame',
			sourcePath: 'solidity/contracts/statoblast/questions/QuestionLedger.sol',
		},
		{
			name: 'questionData',
		},
		{
			name: 'questionForker',
		},
		{
			name: 'securityPoolFactory',
		},
		{
			name: 'settlementRawCollateral',
			sourcePath: 'solidity/contracts/statoblast/questions/QuestionLedger.sol',
		},
		{
			name: 'shareTokenSupplyAttoShares',
			sourcePath: 'solidity/contracts/statoblast/questions/QuestionLedger.sol',
		},
		{
			name: 'lastSettlementSecurityPoolTime',
			sourcePath: 'solidity/contracts/statoblast/questions/QuestionLedger.sol',
		},
		{
			name: 'systemState',
			sourcePath: 'solidity/contracts/statoblast/questions/QuestionLedger.sol',
		},
	],
	sourcePath: 'solidity/contracts/statoblast/questions/QuestionLedger.sol',
	interactions: [
		{
			call: '`initialize()`',
			caller: 'The SecurityPoolFactory only',
			effect: 'Fixes the opening escalation deposit from the universe REP supply; a fork child enters fork migration and records whether its security pool carries a fixed outcome for the question. Sets `lastSettlementSecurityPoolTime` to the security pool time of the ledger universe.',
			declarations: [
				{
					name: 'initialize',
				},
			],
			preconditions:
				'Called once, in the transaction that creates the clone and before the factory registers it; the shared implementation is already initialized and every clone binding read rejects it. A clone the factory did not create stays uninitialized and rejects minting, redemption, escalation deposits and every forker call (`Not initialized`).',
			signals: '`QuestionAccountingCheckpoint` with reason PoolInitialization, zero settlement collateral and share supply, before the factory emits `DeployQuestionLedger`.',
		},
		{
			call: '`initializeSettlement()`',
			caller: 'The canonical security pool',
			effect: 'Runs the first settlement synchronization after the security pool registers the ledger, in the transaction that creates it, and registers the question fee stream. A fork child whose universe has already forked then enters PoolForked.',
			declarations: [
				{
					name: 'initializeSettlement',
				},
			],
			preconditions: 'Caller is the security pool bound into this ledger clone, which has registered the ledger with settlement.',
			signals:
				'Usually none. `QuestionAccountingCheckpoint` with reason CollateralReconciliation only when the synchronized settlement differs from the PoolInitialization figures, as for a fork child whose universe already holds settlement for the question. Then `SystemStateSet` with PoolForked for a fork child whose universe has already forked, after the factory\u2019s `DeployQuestionLedger`.',
		},
		{
			call: '`refreshSecurityPoolFees()`',
			caller: 'Anyone',
			effect: 'Refreshes the linear fee stream and copies settlement values from the claim ledger.',
			declarations: [
				{
					name: 'refreshSecurityPoolFees',
				},
			],
			preconditions: 'The security pool has registered the ledger.',
			signals: '`QuestionAccountingCheckpoint` with reason Accrual only if settlement collateral, share supply or settlement time changes.',
		},
		{
			call: '`burnEscalationWinnerHaircut(amountAttoRep)`',
			caller: 'The active escalation game',
			effect: 'Burns the winning settlement haircut, ordinary surplus and terminal residual REP through Zoltar.',
			declarations: [
				{
					name: 'burnEscalationWinnerHaircut',
				},
			],
			preconditions: 'Caller matches the configured game; REP has already been transferred.',
			signals: 'Relevant share, reporting or central accounting events; no standalone vault accounting.',
		},
		{
			call: '`applyCompleteSetMint(cash, minted, snapshot)`',
			caller: 'The bound settlement module',
			effect: 'Records the funded mint’s final `outcomeSupplyAttoShares`, `questionCash` and `poolTime` from the `QuestionSnapshot` tuple.',
			declarations: [{ name: 'applyCompleteSetMint' }],
			preconditions: 'Operational unforked universe with at least 100 REP of theoretical supply, reporting not started, question not ended and no inherited fork outcome. Settlement has updated backing and refreshed holding fees.',
			signals: 'CompleteSetCreated identifies the settlement module as `creator`. QuestionAccountingCheckpoint records the updated balances. The caller of `SecurityPool.createCompleteSet` pays for the purchase. The security pool later emits CompleteSetsFunded with the share recipient.',
		},
		{
			call: '`mintCompleteSetShares(recipient, minted)`',
			caller: 'The bound settlement module',
			effect: 'Mints complete sets directly to the recipient, invoking its ERC-1155 callback after settlement has applied question accounting and funded complete-set mint fees.',
			declarations: [{ name: 'mintCompleteSetShares' }],
			preconditions: 'Settlement invokes this final step of its funded complete-set mint; the share token requires a positive mint amount and a valid recipient.',
			signals: 'Share-token mint events and recipient acceptance callback.',
		},
		{
			call: '`redeemCompleteSet(amountAttoShares, minimumCash, deadline)`',
			caller: 'A complete-set holder',
			effect: 'Burns complete sets and pays their current collateral entitlement. Released exposure becomes available to the security pool.',
			declarations: [
				{
					name: 'redeemCompleteSet',
				},
			],
			preconditions: 'Operational unforked universe; holder has all outcome shares. The call returns the payout and reverts the burn if it pays less than minimumCash or the block timestamp exceeds deadline.',
			signals: 'Relevant share, reporting or central accounting events; no standalone vault accounting.',
		},
		{
			call: '`redeemShares(minimumCash, deadline)`',
			caller: 'A winning-share holder',
			effect: 'Burns winning shares and pays their central collateral entitlement.',
			declarations: [
				{
					name: 'redeemShares',
				},
			],
			preconditions: 'Operational question with a final outcome; finalized claims retain their protected settlement path. Simulate the call as the holder to quote the payout. It returns the amount paid and reverts if it falls below minimumCash or the block timestamp exceeds deadline.',
			signals: 'Relevant share, reporting or central accounting events; no standalone vault accounting.',
		},
		{
			call: '`depositWalletRepToEscalationGame(outcome, maximumDepositAttoRep)`',
			caller: 'Any reporter',
			effect:
				'Transfers the accepted wallet REP from the caller into the escalation game, which moves it into separate reporter custody and appends its nominal deposit on the chosen outcome without minting reporter backing units; deploys and starts the game on the first deposit. This is the only wallet entry point into a game. Ordinary games burn each increase in the minimum outcome balance as it accrues; continuations do not.',
			declarations: [
				{
					name: 'depositWalletRepToEscalationGame',
				},
			],
			preconditions:
				'No inherited fixed outcome and universe unforked (`Forked`); question ledger operational (`Pool inactive`); without a game, the question has ended (`Question active`); the game is ordinary or a resumed continuation without a fixed outcome, its provisional resolution is `None`, the outcome is not `None`, the first offer in an ordinary game covers 1.3 times the effective start bond (rounded up to the nearest attoREP and capped at the non-decision threshold), every other offer, including any into a resumed continuation, is positive, and the preview accepts a positive amount within the remaining threshold room, which may be one attoREP short to avoid a tie (`Invalid deposit preview`); the caller balance and allowance to this question ledger cover the accepted REP.',
			signals: '`EscalationGameSet` when the game is created, then REP `Transfer`, `DepositOnOutcome`, `EscalationSurplusBurned` when the ordinary minimum increases, and `NonDecisionReached` when the deposit reaches non-decision. The fee refresh emits `QuestionAccountingCheckpoint` if ledger accounting changes.',
		},
		{
			call: '`withdrawFromEscalationGame(outcome, depositIndexes)`',
			caller: 'Anyone, for one recorded depositor',
			effect: 'Settles the supplied local deposit indexes. Payout goes to the recorded owner; losing claims receive no REP.',
			declarations: [
				{
					name: 'withdrawFromEscalationGame',
				},
			],
			preconditions: 'Operational question and final outcome; unresolved parent claims follow the child settlement path.',
			signals: 'Relevant share, reporting or central accounting events; no standalone vault accounting.',
		},
		{
			call: '`withdrawForkedEscalationDeposits(outcome, deposits)`',
			caller: 'Anyone, for one recorded depositor',
			effect:
				'Claims winning deposits the continuation carries from ancestor games without migrating every reporter. Each entry is a `CarriedDeposit { originGame, depositIndex }` naming the ancestor game that accepted the deposit and its index there on `outcome`; the game checks that `originGame` is in its `sourceGame` chain. Payouts go to the recorded owner.',
			declarations: [
				{
					name: 'withdrawForkedEscalationDeposits',
				},
			],
			preconditions: 'Operational finalized question; every entry names a carried, unconsumed deposit on the final outcome; one depositor per batch.',
			signals: 'Relevant share, reporting or central accounting events; no standalone vault accounting.',
		},
		{
			call: '`updateSettlementCollateral()`',
			caller: 'Anyone',
			effect: 'Checkpoints central question fees and updates the local settlement mirror.',
			declarations: [
				{
					name: 'updateSettlementCollateral',
				},
			],
			preconditions: 'The security pool has registered the ledger.',
			signals: '`QuestionAccountingCheckpoint` with reason Accrual only if settlement collateral, share supply or settlement time changes.',
		},
		{
			call: '`activateForkMode()`',
			caller: 'QuestionForker only',
			declarations: [
				{
					name: 'activateForkMode',
				},
			],
			effect: 'Freezes shared security pool accounting and marks the question forked.',
			preconditions: 'The central fork checks apply; its `QuestionForker` callers require that the question was not final before the fork; an inherited fixed outcome is final from its branch activation, so it does not enter fork mode.',
			signals: '`SystemStateSet` on the transition to forked, and none for a repeated call; relevant share, reporting or central accounting events; no standalone vault accounting.',
		},
		{
			call: '`initializeForkedEscalationGame(startBondAttoRep, nonDecisionThresholdAttoRep, fixedQuestionOutcome, sourceGame)`',
			caller: 'QuestionForker only',
			declarations: [
				{
					name: 'initializeForkedEscalationGame',
				},
			],
			effect: 'Deploys a continuation of `sourceGame` with the inherited bond, threshold, start time and outcome, started with that game’s per-outcome carried totals and resolution balances. Sources export only live carry, which never contains spent deposits.',
			preconditions: 'No existing game.',
			signals: 'Relevant share, reporting or central accounting events; no standalone vault accounting.',
		},
		{
			call: '`activate()`',
			caller: '`QuestionForker` only',
			declarations: [
				{
					name: 'activate',
				},
			],
			effect:
				'Makes a prepared child ledger operational and, when it has a continuation game, resumes that game from the shared child branch activation timestamp, then refreshes security pool fee accounting. Until then, a child with a continuation game is not operational, which blocks complete-set minting and wallet reporting.',
			preconditions:
				'The forker activates only a prepared child ledger that has never been operational, once, after its inherited carry is installed and its game is registered as the reporter source; an origin ledger or an activated child, even after its universe forks, reverts with `Ledger already activated`. Resumption requires funded central reporter custody.',
			signals: '`SystemStateSet` with Operational and `ForkContinuationResumed` for a resumed game. The fee refresh emits `QuestionAccountingCheckpoint` if ledger accounting changes. Central checkpoints and stream replacement apply when needed.',
		},
	],
}
