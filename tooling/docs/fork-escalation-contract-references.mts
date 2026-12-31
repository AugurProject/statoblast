import type { ContractReference } from './contract-reference-metadata.mts'
export const forkEscalationContractReferences: ContractReference[] = [
	{
		compiledAbiFingerprint: '5fda064670186b0eddab98597b03e8b5249c6725e710b82220798ed163cf4138',
		name: 'EscalationGame',
		purpose: 'Escrows outcome REP, raises the running resolution cost, detects [non-decision](./glossary.html#non-decision-threshold), and settles local or carried deposits.',
		readAbiFingerprint: '815a8665e2a943e36f8de3c05bf825cedc5d491788982e19dfd1c23145249dea',
		readSurface:
			'Every game is an EIP-1167 clone of `EscalationGameFactory.escalationGameImplementation` bound to its question ledger, and the factory starts it in the call that creates it. Every game time is security pool time, the fork coordinator’s `securityPoolTime(universe)`, which stops at the universe’s native fork; a continuation keeps its source game’s `startTime` on that shared timeline. `finalAfter()` is the deadline the game, the reporter ledger and settlement all use: the question is final once security pool time passes it. `getEscalationGameEndDate()` converts it to an estimated native time for display only. Without a fixed outcome, a game for which `hasReachedNonDecision()` is true never becomes final, although both still return a time. A continuation with a fixed outcome still becomes final once its deadline passes, whatever `hasReachedNonDecision()` returns. Base getters are `questionLedger`, `startTime`, `nonDecisionThresholdAttoRep`, `startBondAttoRep`, `forkContinuation`, `fixedQuestionOutcome`, `sourceGame`, `disputeStakedRepByVaultAttoRep`, `settlementInitialized`, `winningReserveAttoRep`, and `winnerHaircutPaidByFork`. Settlement fixes the winner liability in every game, ordinary or continued; losing local principal and escrow read as zero afterward, while the deposit records stay readable. The game has no fallback, so unknown selectors revert. Every game is bound to a security pool and holds REP in its reporter custody. Each game keeps its own deposits per outcome in arrival order; records are never edited, and consumption is recorded separately by deposit id (`game address << 96 | outcome << 88 | index`). A continuation stores the game it continues in `sourceGame`; an ordinary game’s is zero, which is what `forkContinuation` reports. Inherited claims read the deposit from the ancestor game that accepted it and pay its unchanged principal and reward interval, independently of ancestry depth or claim order. Local deposits are consumed only after finality, so live fork exports never contain spent deposits. `disputeStakedRepByVaultAttoRep` is nominal reporter principal, not collateral value. `getDisputeBackingAttoRep` returns actual game REP, the game’s only escrow total: the game keeps no second count beside its reporter custody. Inherited carry remains aggregate state until each deposit is claimed. Use `previewDepositOnOutcome`, `computeIterativeAttritionCostAttoRep`, `computeTimeSinceStartFromAttritionCostAttoRep`, `computeCurveFinalityElapsed`, `requiredSupportAttoRep`, `finalAfter`, `getEscalationGameEndDate`, `getQuestionResolution`, `getFinalQuestionResolution`, `hasReachedNonDecision`, `canTriggerOwnFork`, `getBindingCapitalAttoRep`, `getOutcomeBalancesAttoRep`, `getDeposit`, `getDeposits`, `getDepositCount`, `isConsumed`, `getOutcomeState`, `getCarryTotalsAttoRep`, and `getLocalUnresolvedPrincipalByVaultAndOutcome` for calculations, lifecycle authorization, pages, carry state, and escrow. `getDeposits(outcome, start, count)` pages one outcome’s own deposits as accepted; `isConsumed(depositId)` reports consumption in this game, of its own or a carried deposit. A retired loser is not marked consumed. To claim carried deposits, page the winning outcome’s deposits in `sourceGame` and each game it continues, and skip those `isConsumed` reports for this game. Wallet reports, including every later deposit into a started game, and finalized withdrawals route through `QuestionLedger` and mint no pool backing units.',
		interactionNotes:
			'A call restricted to the owning question ledger reverts with `Only question ledger` for any other caller, and `start` and `startFromFork` revert with `Only owner` for any caller except the factory that deployed the game. See [escalation deadlines and continuations](../explanation/escalation-game.html).',
		readDeclarations: [
			{
				name: 'previewDepositOnOutcome',
			},
			{
				name: 'disputeStakedRepByVaultAttoRep',
			},
			{
				name: 'getDisputeBackingAttoRep',
			},
			{
				name: 'computeIterativeAttritionCostAttoRep',
			},
			{
				name: 'computeTimeSinceStartFromAttritionCostAttoRep',
			},
			{
				name: 'computeCurveFinalityElapsed',
			},
			{
				name: 'requiredSupportAttoRep',
			},
			{
				name: 'finalAfter',
			},
			{
				name: 'getEscalationGameEndDate',
			},
			{
				name: 'getQuestionResolution',
			},
			{
				name: 'getFinalQuestionResolution',
			},
			{
				name: 'hasReachedNonDecision',
			},
			{
				name: 'canTriggerOwnFork',
			},
			{
				name: 'getBindingCapitalAttoRep',
			},
			{
				name: 'getOutcomeBalancesAttoRep',
			},
			{
				name: 'getDeposit',
			},
			{
				name: 'getDeposits',
			},
			{
				name: 'getDepositCount',
			},
			{
				name: 'isConsumed',
			},
			{
				name: 'getOutcomeState',
			},
			{
				name: 'getCarryTotalsAttoRep',
			},
			{
				name: 'getLocalUnresolvedPrincipalByVaultAndOutcome',
			},
			{
				name: 'questionLedger',
			},
			{
				name: 'forkContinuation',
			},
		],
		readStorageDeclarations: [
			{
				name: 'startTime',
			},
			{
				name: 'nonDecisionThresholdAttoRep',
			},
			{
				name: 'startBondAttoRep',
			},
			{
				name: 'sourceGame',
			},
			{
				name: 'fixedQuestionOutcome',
			},
			{
				name: 'settlementInitialized',
			},
			{
				name: 'winningReserveAttoRep',
			},
			{
				name: 'winnerHaircutPaidByFork',
			},
		],
		sourcePath: 'solidity/contracts/statoblast/escalation/EscalationGame.sol',
		interactions: [
			{
				call: '`start(startBondAttoRep, nonDecisionThresholdAttoRep)`',
				caller: 'Immutable owner, the `EscalationGameFactory`, only (`Only owner`), during the first report',
				effect: 'Initializes a local game and sets activation three days after this call. The factory deploys the game clone and starts it in the same call. For ordinary question ledger games, the factory lowers an oversized configured bond to `nonDecisionThresholdAttoRep - 1` before this call.',
				declarations: [
					{
						name: 'start',
					},
				],
				preconditions: 'Game not already started, and `nonDecisionThresholdAttoRep > startBondAttoRep > 0` (`Invalid game start`).',
				signals: '`GameStarted`',
			},
			{
				call: '`startFromFork(startBondAttoRep, nonDecisionThresholdAttoRep, fixedQuestionOutcome, winnerHaircutPaidByFork, source)`',
				caller: 'Immutable owner, the `EscalationGameFactory`, only (`Only owner`), during continuation deployment',
				effect:
					'Initializes a continuation of `source` with its `startTime`, so the child clock, which starts where the source universe’s stopped, continues the same curve; an optional fixed matching child outcome and immutable fork-time escalation-haircut accounting, and installs the carry in the same call: it records `source` and copies its per-outcome carried principal (`getCarryTotalsAttoRep()`) and resolution balances (`getOutcomeBalancesAttoRep()`). The inherited backing stays in the question’s reporter custody, which every payout reads. With two or more threshold-full inherited balances, `hasReachedNonDecision()` is true from the start and no `NonDecisionReached` event follows; without a fixed outcome, the continuation is then undecided. Deposits are not copied: claims read them from the games that accepted them.',
				declarations: [
					{
						name: 'startFromFork',
					},
				],
				preconditions: 'Game not already started, and `nonDecisionThresholdAttoRep > startBondAttoRep > 0` (`Invalid game start`); `source` is neither zero nor this game (`Bad source game`).',
				signals: '`GameContinuedFromFork`, and `InheritedThresholdTie` when the copied balances meet the non-decision threshold',
			},
			{
				call: '`resumeFromFork()`',
				caller: 'Owning `QuestionLedger` only (`Only question ledger`)',
				effect:
					'Schedules the continuation’s inherited deadline with the reporter ledger. The ledger resumes only in an operational branch, whose security pool clock already continues the source’s timeline, so without a fixed outcome the deadline adds only remaining curve time, and late question materialization never moves it. A fixed outcome follows its inherited security pool deadline, which is the branch’s inherited time when the current fork fixes that question. Resuming schedules nothing when that deadline has already passed, the universe has forked, or the game has neither a fixed outcome nor a strict stake leader. Final resolution reads the same clock, which stops at a native fork, so a fork at or before the deadline interrupts finality. Activation starts a branch’s clock one second past its inherited time, so a deadline at the inherited time, such as a fixed outcome’s, still finalizes when the universe forked before its branch activated.',
				declarations: [
					{
						name: 'resumeFromFork',
					},
				],
				preconditions: 'The owning ledger calls this once, while it activates. The question forker starts the continuation with its carry and resumes it in one transaction, and nothing moves the question’s reporter escrow in between, so the inherited backing is still in custody.',
				signals: '`ForkContinuationResumed`',
			},
			{
				call: '`recordDepositFromQuestionLedger(depositor, outcome, amountAttoRep, expectedCumulativeAttoRep)`',
				caller: 'Owning `QuestionLedger` only (`Only question ledger`)',
				effect: 'Appends the nominal deposit and returns its deposit id. In ordinary games, it burns any increase in the minimum outcome balance through the reporter ledger as it accrues; only the new report\u2019s retained contribution receives collateral credit. Continuations burn no ordinary surplus.',
				declarations: [
					{
						name: 'recordDepositFromQuestionLedger',
					},
				],
				preconditions: 'The `previewDepositOnOutcome` prerequisites: the question ledger previews the same deposit earlier in the call and records exactly the quoted amount and cumulative balance. The outcome is below the threshold (`Outcome full`).',
				signals: '`DepositOnOutcome`, `EscalationSurplusBurned` when the ordinary minimum increases, and `NonDecisionReached` when the deposit reaches non-decision',
			},
			{
				call: '`claimLocalDeposit(depositIndex, outcome)`',
				caller: 'Owning `QuestionLedger` only (`Only question ledger`)',
				declarations: [
					{
						name: 'claimLocalDeposit',
					},
				],
				effect:
					'Settles one local deposit after resolution. The first claim, local or carried, freezes the winning liability but leaves terminal surplus for an explicit `settleGame()` or `sweepResidualRepToQuestionLedger()` call; losers retire together and a valid losing index returns zero repeatedly. A winner consumes its reserved payout and burn and pays the immutable depositor.',
				preconditions:
					'Game final; valid local deposit index, unsettled on the winning outcome; on the first claim, game REP covers the winner reserve (`Winner reserve underfunded`). The calling question ledger requires a non-`None` supplied outcome (`No outcome`), which selects the deposit\u2019s side, and a final question outcome, which it reads from the game\u2019s `getFinalQuestionResolution()`.',
				signals: '`GameSettlementInitialized` on the first claim or settlement. Winners emit `VaultEscrowUpdated` and `ClaimDeposit`, whose burn amount records only REP burned by that claim, and positive payout or burn signals. Retired losers emit no per-deposit settlement event.',
			},
			{
				call: '`claimCarriedDeposit(originGame, outcome, depositIndex)`',
				caller: 'Owning `QuestionLedger` only (`Only question ledger`)',
				declarations: [
					{
						name: 'claimCarriedDeposit',
					},
				],
				effect:
					'Walks from `sourceGame` through each game’s own `sourceGame` until it reaches `originGame`, reads that game’s deposit `depositIndex` on `outcome`, marks its deposit id consumed in this game, spends its payout and burn from the winner reserve, which the first claim or settlement fixes, transfers any positive winning payout, and burns the positive escalation haircut unless the fork already paid it. Sibling continuations of one source keep separate consumption records.',
				preconditions:
					'Game final (`Question not final`); supplied outcome is the final outcome (`Not winning outcome`); `originGame` is `sourceGame` or a game reached by following `sourceGame` links, including the first game that was not carried (`Not a carried game`); the index exists there (`Bad deposit index`); the deposit is not yet consumed in this game (`Deposit settled`); its amount is within the outcome’s unclaimed inherited principal (`Carried source low`); on the first claim, game REP covers the winner reserve (`Winner reserve underfunded`).',
				signals: '`GameSettlementInitialized` on the first claim or settlement; `ClaimDeposit` with `transferredRep = true` and the actual claim burn; `WinningHaircutPrepaid` records the assessed haircut when the fork already paid it. REP payout `Transfer` and escalation-haircut burn signals occur only when positive',
			},
			{
				call: '`settleGame()`',
				caller: 'Anyone',
				declarations: [
					{
						name: 'settleGame',
					},
				],
				effect:
					'Freezes the final outcome, reserves the cumulative winning payout and burn liability, except a haircut the fork already paid, and retires all losing escrow without visiting deposits. Local and carried winning deposits partition the winning balance, so a continuation settles in the same constant work as an ordinary game. Each later winning claim subtracts its payout and burn from that reserve. Burns terminal REP above the reserve; the ordinary minimum-outcome surplus was already burned as deposits arrived. A repeated call with no surplus succeeds. See [reporter liability invariant](./invariants.html#i-reporter-claims).',
				preconditions: 'A final outcome (`Question not final`). Game REP must cover the initial winner reserve (`Winner reserve underfunded`).',
				signals: '`GameSettlementInitialized` once; `ResidualRepBurned` and REP `Transfer` only when surplus is positive',
			},
			{
				call: '`sweepResidualRepToQuestionLedger()`',
				caller: 'Anyone',
				effect: 'Settles like `settleGame()`, but only when there is surplus to burn. Burns terminal surplus through the reporter ledger, with no credit to capital owners.',
				declarations: [
					{
						name: 'sweepResidualRepToQuestionLedger',
					},
				],
				preconditions: 'A final outcome (`Question not final`), game REP that covers the initial winner reserve (`Winner reserve underfunded`), and surplus above it (`No sweepable REP`). Unclaimed deposits do not block the sweep.',
				signals: '`GameSettlementInitialized` if it initializes settlement, then `ResidualRepBurned`',
			},
		],
	},
]
