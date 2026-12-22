import type { ContractReference } from './contract-reference-metadata.mts'
export const oracleMarketContractReferences: ContractReference[] = [
	{
		compiledAbiFingerprint: '3c38394a554e387d8733a196c888f0e776742d81c9ab6ea8a30cc597f4cfbb9d',
		name: 'SharedPoolPriceFeed',
		purpose: 'Canonical REP/collateral reporting and price source for every question in one security pool and universe.',
		readAbiFingerprint: 'd785ebd8ad1f10dc9603e8906d4df5a0e79c48fe3d97f1123161143a097766c6',
		readSurface:
			'`canonicalObservation()` returns the shared observation and epoch. Check a specific report with `previewReportAuthorization(reportId, newExposure)` before using its proof. Accepted price and freshness: `lastPrice`, `lastSettlementTimestamp`, `priceValidUntil` and `isPriceValid`. Pending reports do not extend freshness. Each report sponsor is its OpenOracle reporter and withdraws returned funding from OpenOracle. Every report names `reportCallback` as its OpenOracle callback. Configuration, exposure and candidate getters: `reportCandidates`, `reportOutcome`, `universeId`, `reputationToken`, `aggregateExposureRawCollateral`, `validateExposure`, `conservativePrice`, `minimumToken1ReportRawCollateral`, `minimumToken2ReportAttoRep`, `minimumToken1ReportRawCollateralForPrice`, `getSettlementCallbackGasLimit`, `getRequestPriceCostAttoEth`, `reportAuthorization`, `priceValidityWindowSeconds`, `timeType`, `trackDisputes`, `OPEN_INTEREST_DIVIDER`, `REPORT_OPERATION_GAS_OVERHEAD`, `MAXIMUM_REPORT_OPERATION_DATA_BYTES`, `FEED_SETTLEMENT_GAS_OVERHEAD`, `securityPool`, `openOracle`, `collateralToken`, `minimumReportCollateral`, `weth`, `initialReportPriorityFeeAttoEthPerGas`, `maximumReportPriorityFeeAttoEthPerGas`, `targetPriceErrorForDispute`, `settlementTime`, `disputeDelay`, `protocolFee`, `feePercentage`, `multiplier`, `protocolFeeRecipient`, `escalationHaltMultiplierBps`, `maxSettlementBaseFeeMultiplierBps`, `pendingReportId`, `acceptedExposureLimitRawCollateral`, `acceptedRepExposureLimitAttoRep`, `acceptedEpoch`, `sponsorOperationReport`.',
		sourcePath: 'solidity/contracts/statoblast/oracle/SharedPoolPriceFeed.sol',
		securityBoundary:
			'Timely settlement needs [A-SUBMISSION](./security-model.html#a-submission), [A-INCLUSION](./security-model.html#a-inclusion) and a [round without another dispute](./security-model.html#a-dispute-limit). Assess [correction capability and price accuracy](./security-model.html#correction-test) separately.',
		readDeclarations: [
			{ name: 'reportCandidates' },
			{ name: 'reportOutcome' },
			{ name: 'universeId' },
			{ name: 'reputationToken' },
			{ name: 'aggregateExposureRawCollateral' },
			{ name: 'validateExposure' },
			{ name: 'conservativePrice' },
			{ name: 'minimumToken1ReportRawCollateral' },
			{ name: 'minimumToken2ReportAttoRep' },
			{ name: 'minimumToken1ReportRawCollateralForPrice' },
			{ name: 'getSettlementCallbackGasLimit' },
			{ name: 'getRequestPriceCostAttoEth' },
			{ name: 'canonicalObservation' },
			{ name: 'previewReportAuthorization' },
			{ name: 'reportAuthorization' },
			{ name: 'isPriceValid' },
			{ name: 'priceValidityWindowSeconds' },
			{ name: 'priceValidUntil' },
			{ name: 'securityPool' },
			{ name: 'collateralToken' },
			{ name: 'minimumReportCollateral' },
			{ name: 'initialReportPriorityFeeAttoEthPerGas' },
			{ name: 'maximumReportPriorityFeeAttoEthPerGas' },
		],
		readStorageDeclarations: [
			{ name: 'timeType' },
			{ name: 'trackDisputes' },
			{ name: 'OPEN_INTEREST_DIVIDER' },
			{ name: 'REPORT_OPERATION_GAS_OVERHEAD' },
			{ name: 'MAXIMUM_REPORT_OPERATION_DATA_BYTES' },
			{ name: 'FEED_SETTLEMENT_GAS_OVERHEAD' },
			{ name: 'openOracle' },
			{ name: 'reportCallback' },
			{ name: 'weth' },
			{ name: 'targetPriceErrorForDispute' },
			{ name: 'settlementTime' },
			{ name: 'disputeDelay' },
			{ name: 'protocolFee' },
			{ name: 'feePercentage' },
			{ name: 'multiplier' },
			{ name: 'protocolFeeRecipient' },
			{ name: 'escalationHaltMultiplierBps' },
			{ name: 'maxSettlementBaseFeeMultiplierBps' },
			{ name: 'pendingReportId' },
			{ name: 'acceptedExposureLimitRawCollateral' },
			{ name: 'acceptedRepExposureLimitAttoRep' },
			{ name: 'acceptedEpoch' },
			{ name: 'lastPrice' },
			{ name: 'lastSettlementTimestamp' },
			{ name: 'sponsorOperationReport' },
		],
		interactions: [
			{
				call: '`requestSecurityPoolPrice(proposedRepPerCollateralPrice, requestedInitialRawCollateral, bountyAttoEth, inclusionDeadline)`',
				caller: 'Anyone',
				effect: 'Opens an independently funded report. Collateral and REP pass through the feed into OpenOracle with the caller as reporter, so the caller receives returned funding in its OpenOracle balance.',
				preconditions: 'Approve this feed for exact collateral and REP; positive price; sufficient report stake; msg.value covers the committed bounty; excess ETH is refunded after candidate storage is complete; reporting window open. The block timestamp must be at or before inclusionDeadline.',
				signals: '`PriceRequested`, `ReportFundingAssigned`',
				declarations: [{ name: 'requestSecurityPoolPrice' }],
			},
			{
				call: '`requestSecurityPoolPriceWithOperations(proposedRepPerCollateralPrice, requestedInitialRawCollateral, bountyAttoEth, inclusionDeadline, batch)`',
				caller: 'Anyone',
				effect: 'Opens a report and retains the caller as sponsor for ordered bounded capital operations after acceptance.',
				preconditions: 'Same funding and inclusion checks. The batch deadline must allow time for settlement. Supply price bounds and sufficient callback gas.',
				signals: '`PriceRequested`, `ReportFundingAssigned`, `ReportOperationAttempted`',
				declarations: [{ name: 'requestSecurityPoolPriceWithOperations' }],
			},
			{
				call: '`settleReport(reportId, amount1, amount2)`',
				caller: 'This feed’s `reportCallback` only, for a report this feed created',
				effect: 'Validates report economics, freshness, base-fee ceiling and exposure. An acceptance records the candidate and canonical prices before sponsor operations use the canonical price.',
				preconditions: 'Known pending candidate; relayed by `SharedPoolReportCallback` after its settlement gas check.',
				signals: '`PriceCandidateAccepted`, `PriceReported`, `PriceReportRejected`, `PriceReportDeferred`, `ReportOperationAttempted`',
				declarations: [{ name: 'settleReport' }],
			},
			{
				call: '`recoverReport(reportId)`',
				caller: 'Anyone',
				effect: 'Retries a settled candidate using stored OpenOracle amounts and timestamps. Funding withdrawal remains separate.',
				preconditions: 'Known unprocessed report with nonzero settlement timestamp. Accepting its price or attempting operations under a fresh canonical price requires base fee at or below its cap; other invalid candidates can retire above the cap.',
				signals: '`PendingReportRecovered` and report outcome events',
				declarations: [{ name: 'recoverReport' }],
			},
			{
				call: '`recoverSettledPendingReport()`',
				caller: 'Anyone',
				effect: 'Recovers the latest pending candidate through recoverReport.',
				preconditions: 'Latest candidate is settled and recoverable.',
				signals: '`PendingReportRecovered` and report outcome events',
				declarations: [{ name: 'recoverSettledPendingReport' }],
			},
		],
	},
	{
		compiledAbiFingerprint: '23e6a802f732ffa5410d283071b4159873d56189898fae68e87287f3268bafdf',
		name: 'ForkBranchOracle',
		moduleSections: [
			{
				title: 'Confirmation rule',
				paragraphs: [
					'Branch reports are open only in the eighth week after the fork, `PRICING_TIME` long and starting `PRICING_OPENS_AFTER_FORK` after it. An accepted price confirms its branch while it is at least `CONFIRMATION_BPS`, 80%, of parent REP. One clock per fork starts at the first accepted price of any branch and runs until pricing ends. A branch is confirmed if confirming prices stood for more than half of that clock.',
					'A fork’s first price counts only if at least `MINIMUM_PRICED_TIME`, 72 hours, remains. Without one, no branch is confirmed. If more than one branch qualifies, none is confirmed.',
					'The contract orders reports of a branch by the time of their last OpenOracle report or dispute, not by settlement. It ignores an older report. Of two reports of equal age, the one that does not confirm wins. A report settled after pricing ends has no effect.',
				],
			},
			{
				title: 'Report terms',
				paragraphs: [
					'Each report trades `reportBranchAttoRep(branch)`, the branch’s theoretical REP supply divided by `REPORT_SUPPLY_DIVISOR` (2,000), against the parent REP the reporter names. A report settles 480 seconds after its last price. Each dispute raises the size by 15% until it reaches ten times the opening size, and pays the replaced reporter a 1% fee. Several reports of one branch can run at once.',
				],
			},
		],
		purpose: 'Decides once per fork, for every security pool, whether market prices confirm one branch. It compares branch REP with parent REP through OpenOracle, holds no funds between transactions and has no controller.',
		readAbiFingerprint: '6008748cb615729783eca5dc66fd69be40a4bcd0ff0cb837fb7ab8ed8a00081f',
		readSurface:
			'`confirmedBranch(parent)` returns the confirmed child universe ID. It returns zero while pricing runs and when no single branch is confirmed. `pricingEnds(parent)` gives the time from which the result is final. `reportBranchAttoRep(branch)` gives the branch REP a new report needs. `branchPrices` holds each branch’s last accepted report and its confirming time, `forkResults` the fork’s clock and confirmed count, and `branchReports` the fork and branch of an OpenOracle report ID. The rule’s constants are `PRICING_OPENS_AFTER_FORK`, `PRICING_TIME`, `MINIMUM_PRICED_TIME`, `CONFIRMATION_BPS` and `REPORT_SUPPLY_DIVISOR`. `zoltar` and `openOracle` identify the contracts it reads.',
		securityBoundary:
			'A confirmation is only as good as the reports behind it. It relies on [A-SUBMISSION](./security-model.html#a-submission), [A-INCLUSION](./security-model.html#a-inclusion) and on somebody disputing false prices. Nothing pays anyone to report a branch. [Fork risk](../explanation/coverage.html#branch-confirmation) describes the result of a missing or false confirmation.',
		sourcePath: 'solidity/contracts/statoblast/oracle/ForkBranchOracle.sol',
		readDeclarations: [{ name: 'pricingEnds' }, { name: 'reportBranchAttoRep' }, { name: 'confirmedBranch' }],
		readStorageDeclarations: [{ name: 'PRICING_OPENS_AFTER_FORK' }, { name: 'PRICING_TIME' }, { name: 'MINIMUM_PRICED_TIME' }, { name: 'CONFIRMATION_BPS' }, { name: 'REPORT_SUPPLY_DIVISOR' }, { name: 'zoltar' }, { name: 'openOracle' }, { name: 'branchPrices' }, { name: 'forkResults' }, { name: 'branchReports' }],
		interactions: [
			{
				call: '`report(parent, outcome, parentAttoRep)`',
				caller: 'Anyone',
				effect: 'Creates the branch’s child universe if needed and opens an OpenOracle report that offers the fixed amount of branch REP against `parentAttoRep`. The caller is the reporter and receives returned funding in its OpenOracle balance. `msg.value` becomes the settler reward.',
				preconditions: 'The parent has forked (`Universe has not forked`) and pricing is open (`Branch pricing closed`). The caller has approved this contract for both REP amounts. `msg.value` fits in uint96 (`Settler reward too large`). The branch supply yields a usable report size (`Branch supply unsupported`).',
				signals: '`BranchReportOpened`',
				declarations: [{ name: 'report' }],
			},
			{
				call: '`openOracleCallback(reportId, branchAttoRep, parentAttoRep)`',
				caller: 'OpenOracle only (`Callback not from OpenOracle`), when a report settles',
				effect: 'Applies the [confirmation rule](#confirmation-rule) to the settled price. A report that is late, older than the current price or too close to the end returns without an effect. The function also receives the settlement timestamp and both token addresses and ignores them.',
				preconditions: 'This contract opened the report (`Unknown branch report`). A settlement that supplies too little callback gas reverts, so the report stays open for another settler.',
				signals: '`BranchPriceAccepted` for an applied price; none for an ignored one',
				declarations: [{ name: 'openOracleCallback' }],
			},
		],
	},
	{
		compiledAbiFingerprint: 'b8fc79766c5d684e156f7abf4fed2112315a27c888c0926ec89112d4913cfba2',
		name: 'ShareToken',
		moduleSections: [
			{
				title: 'Migration eligibility',
				paragraphs: ['`isForkMigrationEligible(sourceUniverse)` is true when the source universe forked while the question’s claims were live. Before sealing, the claim ledger excludes claims already final at the fork. After sealing the frozen assignment controls. Protected shares redeem in the source universe.'],
			},
		],
		purpose: "Stores universe-aware ERC-1155 [outcome shares](./glossary.html#outcome-share) and materializes a holder's persistent source entitlement in selected fork branches.",
		readAbiFingerprint: '597d874732f653b4bc69a1ba53abde9a78f4318de8445987ed9b6bc5bd5f5ef1',
		readSurface:
			'Base and relationship getters are `name`, `symbol`, `zoltar`, `securityPoolFactory`, and `canonicalQuestionLedgerByUniverse`. `securityPoolFactory` is the factory that created the token and the only account that registers its question ledgers. Only `canonicalQuestionLedgerByUniverse(universeId)` can mint complete sets or burn shares in that universe. Holders can also call [migrate](#interactions) to mint their eligible shares in child universes. Standard ERC-1155 reads are `supportsInterface`, `balanceOf`, `balanceOfBatch`, and `isApprovedForAll`; the token keeps no per-id supply, and each question\u2019s outcome supply is the claim ledger\u2019s. Protocol-specific reads are `balanceOfShares`, `getMigratedShareAmountAttoShares`, `getTokenId`, `isSourceBalanceLocked`, and `isForkMigrationEligible`. `isSourceBalanceLocked(id, holder)` is true once migration locked transfers of the holder\u2019s source balance. See [migration eligibility](#migration-eligibility).',
		readDeclarations: [
			{
				name: 'supportsInterface',
				sourcePath: 'solidity/contracts/statoblast/tokens/ERC1155.sol',
			},
			{
				name: 'balanceOf',
				sourcePath: 'solidity/contracts/statoblast/tokens/ERC1155.sol',
			},
			{
				name: 'balanceOfBatch',
				sourcePath: 'solidity/contracts/statoblast/tokens/ERC1155.sol',
			},
			{
				name: 'isApprovedForAll',
				sourcePath: 'solidity/contracts/statoblast/tokens/ERC1155.sol',
			},
			{
				name: 'balanceOfShares',
			},
			{
				name: 'isForkMigrationEligible',
			},
			{
				name: 'getMigratedShareAmountAttoShares',
			},
			{
				name: 'getTokenId',
			},
		],
		readStorageDeclarations: [
			{
				name: 'name',
			},
			{
				name: 'symbol',
			},
			{
				name: 'zoltar',
			},
			{
				name: 'securityPoolFactory',
			},
			{
				name: 'canonicalQuestionLedgerByUniverse',
			},
			{
				name: 'isSourceBalanceLocked',
			},
		],
		sourcePath: 'solidity/contracts/statoblast/tokens/ShareToken.sol',
		interactions: [
			{
				call: '`setApprovalForAll(operator, approved)`',
				caller: 'Any token account setting its own operator approval',
				effect: "Sets or clears the operator's authority over all of the caller's outcome-token balances.",
				declarations: [
					{
						name: 'setApprovalForAll',
						sourcePath: 'solidity/contracts/statoblast/tokens/ERC1155.sol',
					},
				],
				preconditions: 'The operator differs from the caller and from the token itself, which `isApprovedForAll` always reports as an operator.',
				signals: '`ApprovalForAll`',
			},
			{
				call: '`safeTransferFrom(from, to, id, value, data)`',
				caller: 'Share holder or approved ERC-1155 operator',
				effect: 'Transfers one outcome-token balance without changing supply.',
				declarations: [
					{
						name: 'safeTransferFrom',
						sourcePath: 'solidity/contracts/statoblast/tokens/ERC1155.sol',
					},
				],
				preconditions: 'Caller holds the source balance or has operator approval; the source account has not materialized that token into a child branch; destination is nonzero; the source balance is sufficient; a contract recipient returns the selector for `onERC1155Received`. Pass `0x` for empty `data`.',
				signals: '`TransferSingle`',
			},
			{
				call: '`safeBatchTransferFrom(from, to, ids, values, data)`',
				caller: 'Source account or approved ERC-1155 operator',
				effect: 'Transfers each listed outcome-token balance without changing supply. Empty batches change no balances.',
				declarations: [
					{
						name: 'safeBatchTransferFrom',
						sourcePath: 'solidity/contracts/statoblast/tokens/ERC1155.sol',
					},
				],
				preconditions:
					'ID and value array lengths match; caller is the source account or has operator approval; destination is nonzero; no listed source token is locked by child materialization; source balances are sufficient. A contract recipient must return the selector for `onERC1155BatchReceived`, including for an empty batch. Pass `0x` for empty `data`.',
				signals: '`TransferBatch`, including empty batches',
			},
			{
				call: '`migrate(universeId, outcome, targetOutcomeIndexes)`',
				caller: 'Holder of the source shares',
				effect:
					"If needed, first puts the source question ledger into fork mode and records its fork snapshot; this applies to an operational source and to a ledger that was prepared in its universe but never activated before that universe forked. A single-target call may lazily materialize that child's question ledger once the security pool's fork branch into that universe is active; it never prepares, starts, or activates the branch itself, so the call stays within the transaction gas limit. It keeps and locks the holder's source entitlement, then mints each selected child-universe token ID up to the current source balance. Later source additions materialize only the unminted delta. A contract holder receives the ERC-1155 single-receiver callback for each mint; rejection rolls back the mint and preceding fork or child setup.",
				declarations: [
					{
						name: 'migrate',
					},
				],
				preconditions:
					'The source share outcome is Invalid (0), Yes (1) or No (2). The target indexes are answers to the fork question. Source universe forked; for a security pool question, `isForkMigrationEligible(sourceUniverse)` is true (`ShareToken question finalized before fork`): shares of a question whose claims were final before the fork redeem in the source universe; a canonical source question ledger that is not yet `PoolForked` has no final outcome, because `QuestionForker.initiateQuestionLedgerFork` rejects one (`Question finalized before fork`); an inherited fixed outcome is final from its branch activation, so its shares redeem in that universe and cannot migrate; positive source balance; nonempty, strictly increasing, well-formed outcomes; every target in a multi-target call already has a canonical child question ledger; a single target without one requires the security pool\u2019s fork branch into that universe to be active (`Fork branch not active: run prepareBranch, startBranch and activateBranch first`); each target is an immediate native child, including when its bound question contract skips intermediate reporter ancestors; at least one selected child has an unmaterialized balance; a contract holder accepts `onERC1155Received` for every target mint.',
				signals: 'Canonical child preparation may emit `DeployQuestionLedger`. Successful materialization emits ERC-1155 `TransferSingle` and `Migrate` for each target.',
			},
			{
				call: '`registerQuestionLedger(universeId, questionLedger)`',
				caller: '`securityPoolFactory` only (`ShareToken caller is not its security pool factory`)',
				effect:
					'Makes `questionLedger` the universe\u2019s `canonicalQuestionLedgerByUniverse`, the only account authorized to mint complete sets or burn shares in that universe. The factory calls this in the call that deploys and registers the ledger, for an origin ledger and for each fork child the `QuestionForker` has it deploy.',
				declarations: [
					{
						name: 'registerQuestionLedger',
					},
				],
				preconditions: 'The universe has no canonical question ledger yet (`ShareToken universe already has a canonical pool`).',
				signals: 'None; the factory emits `DeployQuestionLedger`.',
			},
			{
				call: '`mintCompleteSets(universeId, account, amountAttoShares)`',
				caller: 'The universe\u2019s canonical `QuestionLedger`',
				effect: "Mints `amountAttoShares` each of Invalid, Yes, and No to `account`, then invokes its ERC-1155 batch-receiver callback when it is a contract. Rejection rolls back the mint and the question ledger's surrounding transaction.",
				declarations: [
					{
						name: 'mintCompleteSets',
					},
				],
				preconditions: 'Caller is the universe\u2019s canonical question ledger (`ShareToken caller is not authorized to mint complete sets`); `account` is nonzero; `amountAttoShares` is positive; a contract account accepts `onERC1155BatchReceived`.',
				signals: '`TransferBatch` on a successful callback',
			},
			{
				call: '`burnCompleteSets(universeId, owner, amountAttoShares)`',
				caller: 'The universe\u2019s canonical `QuestionLedger`',
				effect: 'Burns `amountAttoShares` each of Invalid, Yes, and No from `owner`; global outcome supplies may differ.',
				declarations: [
					{
						name: 'burnCompleteSets',
					},
				],
				preconditions: 'Caller is the universe\u2019s canonical question ledger (`ShareToken caller is not authorized to burn complete sets`); `owner` is nonzero and has at least `amountAttoShares` of every outcome.',
				signals: '`TransferBatch`',
			},
			{
				call: '`burnTokenId(universeId, outcome, owner)`',
				caller: 'The universe\u2019s canonical `QuestionLedger`',
				effect: "Burns `owner`'s full balance for the given universe and share outcome and returns the burned amount.",
				declarations: [
					{
						name: 'burnTokenId',
					},
				],
				preconditions: '`owner` is nonzero; caller is the canonical question ledger of the token\u2019s universe (`ShareToken caller is not authorized to burn this token id`).',
				signals: '`TransferSingle`, including when the burned balance is zero',
			},
		],
	},
]
