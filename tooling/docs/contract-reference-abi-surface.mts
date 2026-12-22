import assert from 'node:assert/strict'
import { isPlainRecord } from '@zoltar/core-shared/validation/guards'
export const entrypointSignaturesBySource: Record<string, Record<string, string[]>> = {
	'solidity/contracts/ZoltarQuestionData.sol': {
		createQuestion: ['external(QuestionData,string[])'],
	},
	'solidity/contracts/Zoltar.sol': {
		forkUniverse: ['external(uint256,uint256,uint256)'],
		burnRep: ['external(uint256,uint256)'],
		ensureChild: ['external(uint256,uint256)'],
		addRepToMigrationBalance: ['external(uint256,uint256)'],
		migrateRep: ['external(uint256,uint256,MigrationTarget[])'],
		splitMigrationRep: ['external(uint256,uint256,uint256[],uint256)'],
	},
	'solidity/contracts/ReputationToken.sol': {
		initialize: ['external(uint256,uint256,uint256)'],
		mint: ['external(address,uint256)'],
		burn: ['external(address,uint256)'],
	},
	'solidity/contracts/ERC20.sol': {
		transfer: ['public(address,uint256)'],
		approve: ['public(address,uint256)'],
		transferFrom: ['public(address,address,uint256)'],
	},
	'solidity/contracts/vendor/authorization/ERC20Authorization.sol': {
		permit: ['external(address,address,uint256,uint256,uint8,bytes32,bytes32)'],
		transferWithAuthorization: ['external(address,address,uint256,uint256,uint256,bytes32,uint8,bytes32,bytes32)'],
		receiveWithAuthorization: ['external(address,address,uint256,uint256,uint256,bytes32,uint8,bytes32,bytes32)'],
		cancelAuthorization: ['external(address,bytes32,uint8,bytes32,bytes32)'],
	},
	'solidity/contracts/statoblast/factories/SecurityPoolFactory.sol': {
		deploySecurityPool: ['external(bytes)'],
		ensurePriceFeed: ['external(address,uint256)'],
		deploySecurityPoolQuestionLedger: ['external(uint256,uint256)'],
		deployChildQuestionLedger: ['external(IQuestionLedger,uint256)'],
	},
	'solidity/contracts/statoblast/questions/QuestionLedger.sol': {
		initialize: ['external()'],
		initializeSettlement: ['external()'],
		refreshSecurityPoolFees: ['public()'],
		burnEscalationWinnerHaircut: ['external(uint256)'],
		applyCompleteSetMint: ['external(uint256,uint256,QuestionSnapshot)'],
		mintCompleteSetShares: ['external(address,uint256)'],
		redeemCompleteSet: ['external(uint256,uint256,uint256)'],
		redeemShares: ['external(uint256,uint256)'],
		depositWalletRepToEscalationGame: ['external(BinaryOutcomes.BinaryOutcome,uint256)'],
		withdrawFromEscalationGame: ['external(BinaryOutcomes.BinaryOutcome,uint256[])'],
		withdrawForkedEscalationDeposits: ['external(QuestionOutcome,CarriedDeposit[])'],
		updateSettlementCollateral: ['public()'],
		activateForkMode: ['external()'],
		initializeForkedEscalationGame: ['external(uint256,uint256,BinaryOutcomes.BinaryOutcome,address)'],
		activate: ['external()'],
	},
	'solidity/contracts/statoblast/questions/QuestionForker.sol': {
		materialize: ['external(IQuestionLedger,uint256,bool)'],
		prepare: ['external(IQuestionLedger,uint256)'],
		initiateQuestionLedgerFork: ['external(IQuestionLedger)'],
		forkZoltarWithOwnEscalationGame: ['external(IQuestionLedger)'],
	},
	'solidity/contracts/statoblast/escalation/EscalationGame.sol': {
		start: ['external(uint256,uint256)'],
		startFromFork: ['external(uint256,uint256,BinaryOutcomes.BinaryOutcome,bool,address)'],
		resumeFromFork: ['external()'],
		recordDepositFromQuestionLedger: ['external(address,BinaryOutcomes.BinaryOutcome,uint256,uint256)'],
		claimCarriedDeposit: ['external(address,BinaryOutcomes.BinaryOutcome,uint256)'],
		claimLocalDeposit: ['external(uint256,BinaryOutcomes.BinaryOutcome)'],
		settleGame: ['external()'],
		sweepResidualRepToQuestionLedger: ['external()'],
	},
	'solidity/contracts/statoblast/oracle/SharedPoolPriceFeed.sol': {
		requestSecurityPoolPrice: ['external(uint256,uint256,uint256,uint256)'],
		requestSecurityPoolPriceWithOperations: ['external(uint256,uint256,uint256,uint256,IReportOperations.Batch)'],
		settleReport: ['external(uint256,uint256,uint256)'],
		recoverReport: ['public(uint256)'],
		recoverSettledPendingReport: ['external()'],
	},
	'solidity/contracts/statoblast/oracle/ForkBranchOracle.sol': {
		report: ['external(uint256,uint256,uint128)'],
		openOracleCallback: ['external(uint256,uint256,uint256,uint256,address,address)'],
	},
	'solidity/contracts/statoblast/tokens/ERC1155.sol': {
		setApprovalForAll: ['external(address,bool)'],
		safeTransferFrom: ['external(address,address,uint256,uint256,bytes)'],
		safeBatchTransferFrom: ['external(address,address,uint256[],uint256[],bytes)'],
	},
	'solidity/contracts/statoblast/tokens/ShareToken.sol': {
		migrate: ['external(uint256,BinaryOutcomes.BinaryOutcome,uint256[])'],
		registerQuestionLedger: ['external(uint256,IQuestionLedger)'],
		mintCompleteSets: ['external(uint256,address,uint256)'],
		burnCompleteSets: ['external(uint256,address,uint256)'],
		burnTokenId: ['external(uint256,BinaryOutcomes.BinaryOutcome,address)'],
	},
}
export const interfaceEntrypointExclusionsBySource: Record<string, string[]> = {}
export const stateChangingAbiFingerprintBySource: Record<string, string> = {
	'solidity/contracts/statoblast/escalation/EscalationGame.sol': '25b933929aad24a4c3f82d430db5c5d49893f8a5c7ce9aec735d5380bcd825e2',
	'solidity/contracts/ERC20.sol': '6c4161bf27a2ed1bc2de94b58253a8ec4201e28d125571cb2124238753387a22',
	'solidity/contracts/ReputationToken.sol': '16cd8a3b434da6181c28509a63a0bb1d7243502af59921c1b3e665839ff3f349',
	'solidity/contracts/Zoltar.sol': '3a1eba1ef3de562991eae76d5f90091e85098a15e372a4177bb6ad76dc3393d0',
	'solidity/contracts/ZoltarQuestionData.sol': '904b4369195f070fa3b04bbcbc1acba529810ffa2da4667569cd9168ac568d65',
	'solidity/contracts/statoblast/oracle/SharedPoolPriceFeed.sol': '3d45306b66d67e62b8c85495d886e83fc44525875114133c14a6750e6099e151',
	'solidity/contracts/statoblast/oracle/ForkBranchOracle.sol': 'a8004b97b2ec50ad60157830473069831986241450ca2c6e4c006fc4eb3e5dc5',
	'solidity/contracts/statoblast/questions/QuestionLedger.sol': 'd2e4e74a00c1f9062f1c38dfa25555b1777f579f3cb871cc0ba4cb15fc3fdc31',
	'solidity/contracts/statoblast/questions/QuestionForker.sol': '975848a4483dc212d2e8ed4f11b90c48d0162c32ab9473099b6e2be1f394f876',
	'solidity/contracts/statoblast/factories/SecurityPoolFactory.sol': '6f0c0ade96bd30df647b453178a0441209c4a4a101adf32800cafd7faae189e1',
	'solidity/contracts/statoblast/tokens/ERC1155.sol': 'b844f1985ddaa7d364d1fa2a4a145a8f8ea1c2506dc625a4c68a485d5148da21',
	'solidity/contracts/statoblast/tokens/ShareToken.sol': '9e7195ab1d31a90c9bfe960b2337b1e6e304184481cf21ec8db8ceee0e603566',
	'solidity/contracts/vendor/authorization/ERC20Authorization.sol': '6bfae34f9210ed80f176774eb2b5a3624060ce4be34825ca84949ddcfb8024d2',
}
export const readDeclarationExclusionsBySource: Record<string, string[]> = {
	'solidity/contracts/statoblast/oracle/SharedPoolPriceFeed.sol': ['weth', 'targetPriceErrorForDispute', 'settlementTime', 'disputeDelay', 'protocolFee', 'feePercentage', 'multiplier', 'protocolFeeRecipient', 'escalationHaltMultiplierBps', 'maxSettlementBaseFeeMultiplierBps'],
}
export function assertCoordinatorDataFunctionInventory(coordinatorData: string, compiledContractArtifacts: unknown): void {
	const coordinatorIndex: unknown = JSON.parse(coordinatorData)
	assert.ok(isPlainRecord(coordinatorIndex))
	const documentedFunctions = coordinatorIndex['functions']
	assert.ok(isPlainRecord(documentedFunctions), 'Coordinator data must provide its complete function inventory')
	assert.ok(isPlainRecord(compiledContractArtifacts))
	const contracts = compiledContractArtifacts['contracts']
	assert.ok(isPlainRecord(contracts))
	const coordinatorSource = contracts['contracts/statoblast/oracle/SharedPoolPriceFeed.sol']
	assert.ok(isPlainRecord(coordinatorSource))
	const coordinatorArtifact = coordinatorSource['SharedPoolPriceFeed']
	assert.ok(isPlainRecord(coordinatorArtifact))
	const abi = coordinatorArtifact['abi']
	assert.ok(Array.isArray(abi))
	const compiledFunctionNames = Array.from(
		new Set(
			abi.flatMap(entry => {
				if (!isPlainRecord(entry) || entry['type'] !== 'function' || typeof entry['name'] !== 'string') return []
				return [entry['name']]
			}),
		),
	).sort()
	assert.deepEqual(Object.keys(documentedFunctions).sort(), compiledFunctionNames, 'Coordinator data function inventory must exactly match the compiled ABI')
	const documentedSignatures = coordinatorIndex['functionSignatures']
	assert.ok(isPlainRecord(documentedSignatures), 'Coordinator data must provide its documented signatures')
	assert.deepEqual(Object.keys(documentedSignatures).sort(), compiledFunctionNames, 'Coordinator signature inventory must exactly match the compiled ABI')
	for (const [name, signature] of Object.entries(documentedSignatures)) {
		const entry: unknown = abi.find(value => isPlainRecord(value) && value['type'] === 'function' && value['name'] === name)
		assert.ok(isPlainRecord(entry), `Unknown documented coordinator function: ${name}`)
		assert.equal(documentedFunctions[name], entry['stateMutability'], `Coordinator mutability must match the compiled ABI: ${name}`)
		const inputs: unknown = entry['inputs']
		assert.ok(Array.isArray(inputs))
		const types = inputs.map((input: unknown) => {
			assert.ok(isPlainRecord(input) && typeof input['type'] === 'string')
			return input['type']
		})
		assert.equal(signature, `${name}(${types.join(',')})`, `Coordinator signature must match the compiled ABI: ${name}`)
	}
}
