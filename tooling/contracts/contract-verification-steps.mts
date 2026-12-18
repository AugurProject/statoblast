export type CompilerProfile = 'main' | 'openOracle' | 'claimLedger'

type StepDefinition = {
	artifactPath: string
	compilerProfile: CompilerProfile
	contractName: string
	// Source path inside the profile's standard JSON input when it differs
	// from the merged artifact path (the OpenOracle pass compiles under its
	// upstream layout).
	inputPath?: string
}

export const UNVERIFIABLE_STEPS: Readonly<Record<string, string>> = {
	proxyDeployer: 'raw EVM deterministic proxy with no Solidity source',
}

export const STEP_DEFINITIONS: Readonly<Record<string, StepDefinition>> = {
	deploymentStatusReader: {
		artifactPath: 'contracts/DeploymentStatusReader.sol',
		compilerProfile: 'main',
		contractName: 'DeploymentStatusReader',
	},
	weth: {
		artifactPath: 'contracts/statoblast/WETH9.sol',
		compilerProfile: 'main',
		contractName: 'WETH9',
	},
	reputationToken: {
		artifactPath: 'contracts/GenesisReputationToken.sol',
		compilerProfile: 'main',
		contractName: 'GenesisReputationToken',
	},
	multicall3: {
		artifactPath: 'contracts/statoblast/Multicall3.sol',
		compilerProfile: 'main',
		contractName: 'Multicall3',
	},
	zoltarQuestionData: {
		artifactPath: 'contracts/ZoltarQuestionData.sol',
		compilerProfile: 'main',
		contractName: 'ZoltarQuestionData',
	},
	zoltar: {
		artifactPath: 'contracts/Zoltar.sol',
		compilerProfile: 'main',
		contractName: 'Zoltar',
	},
	securityPoolUnderwriterLedgerImplementation: {
		artifactPath: 'contracts/statoblast/securityPool/capital/SecurityPoolUnderwriterLedger.sol',
		compilerProfile: 'main',
		contractName: 'SecurityPoolUnderwriterLedger',
	},
	securityPoolUnderwriterOperationsDelegate: {
		artifactPath: 'contracts/statoblast/securityPool/capital/SecurityPoolUnderwriterOperationsDelegate.sol',
		compilerProfile: 'main',
		contractName: 'SecurityPoolUnderwriterOperationsDelegate',
	},
	securityPoolCommitmentIndexImplementation: {
		artifactPath: 'contracts/statoblast/securityPool/commitments/SecurityPoolCommitmentIndex.sol',
		compilerProfile: 'main',
		contractName: 'SecurityPoolCommitmentIndex',
	},
	securityPoolCapitalFeeStreamsImplementation: {
		artifactPath: 'contracts/statoblast/securityPool/capital/SecurityPoolCapitalFeeStreams.sol',
		compilerProfile: 'main',
		contractName: 'SecurityPoolCapitalFeeStreams',
	},
	securityPoolClaimLedgerImplementation: {
		artifactPath: 'contracts/statoblast/securityPool/settlement/SecurityPoolClaimLedger.sol',
		compilerProfile: 'claimLedger',
		contractName: 'SecurityPoolClaimLedger',
	},
	securityPoolCollateralCustodyImplementation: {
		artifactPath: 'contracts/statoblast/securityPool/settlement/SecurityPoolCollateralCustody.sol',
		compilerProfile: 'main',
		contractName: 'SecurityPoolCollateralCustody',
	},
	securityPoolReporterLedgerImplementation: {
		artifactPath: 'contracts/statoblast/securityPool/reporting/SecurityPoolReporterLedger.sol',
		compilerProfile: 'main',
		contractName: 'SecurityPoolReporterLedger',
	},
	securityPoolForkCoordinatorImplementation: {
		artifactPath: 'contracts/statoblast/securityPool/fork/SecurityPoolForkCoordinator.sol',
		compilerProfile: 'main',
		contractName: 'SecurityPoolForkCoordinator',
	},
	securityPoolRepairAuctionImplementation: {
		artifactPath: 'contracts/statoblast/securityPool/repair/SecurityPoolRepairAuction.sol',
		compilerProfile: 'main',
		contractName: 'SecurityPoolRepairAuction',
	},
	openOracle: {
		artifactPath: 'contracts/statoblast/openOracle/OpenOracle.sol',
		compilerProfile: 'openOracle',
		contractName: 'OpenOracle',
		inputPath: 'src/OpenOracleSlim.sol',
	},
	shareTokenFactory: {
		artifactPath: 'contracts/statoblast/factories/ShareTokenFactory.sol',
		compilerProfile: 'main',
		contractName: 'ShareTokenFactory',
	},
	sharedPoolPriceFeedImplementation: {
		artifactPath: 'contracts/statoblast/oracle/SharedPoolPriceFeed.sol',
		compilerProfile: 'main',
		contractName: 'SharedPoolPriceFeed',
	},
	questionForker: {
		artifactPath: 'contracts/statoblast/questions/QuestionForker.sol',
		compilerProfile: 'main',
		contractName: 'QuestionForker',
	},
	escalationGameFactory: {
		artifactPath: 'contracts/statoblast/factories/EscalationGameFactory.sol',
		compilerProfile: 'main',
		contractName: 'EscalationGameFactory',
	},
	securityPoolFactory: {
		artifactPath: 'contracts/statoblast/factories/SecurityPoolFactory.sol',
		compilerProfile: 'main',
		contractName: 'SecurityPoolFactory',
	},
}
