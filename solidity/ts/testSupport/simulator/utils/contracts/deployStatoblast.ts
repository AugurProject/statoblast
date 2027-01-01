import { encodeDeployData, encodeAbiParameters, getCreate2Address, getCreateAddress, keccak256, type Address, type Hex, toHex } from '@zoltar/core-shared/evm/ethereum'
import { createQuestionLedgerAddressHelper } from '../../../evm/questionLedgerAddressDerivation'
import { createDeploymentStatusReaderAddressHelper } from '@zoltar/core-shared/deployment/deploymentAddresses'
import { createStatoblastInitCodes } from '@zoltar/statoblast-shared/deployment/initCodes'
import { mapSecurityPoolModules, SECURITY_POOL_MODULE_IDS } from '@zoltar/statoblast-shared/deployment/deploymentAddresses'
import { createZoltarAddressHelpers } from '@zoltar/zoltar-shared/deployment/deploymentAddresses'
import { DEFAULT_PROTOCOL_CONFIG } from '@zoltar/core-shared/deployment/protocolConfig'
import type { WriteClient } from '../clients'
import { GENESIS_REPUTATION_TOKEN, PROXY_DEPLOYER_ADDRESS } from '../constants'
import { addressString } from '../bigint'
import { contractExists } from '../utilities'
import {
	DeploymentStatusReader_DeploymentStatusReader,
	statoblast_Multicall3_Multicall3,
	statoblast_oracle_SharedPoolPriceFeed_SharedPoolPriceFeed,
	statoblast_factories_EscalationGameFactory_EscalationGameFactory,
	statoblast_factories_SecurityPoolFactory_SecurityPoolFactory,
	statoblast_factories_ShareTokenFactory_ShareTokenFactory,
	statoblast_openOracle_OpenOracle_OpenOracle,
	statoblast_questions_QuestionForker_QuestionForker,
	statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger,
	statoblast_securityPool_capital_SecurityPoolUnderwriterOperationsDelegate_SecurityPoolUnderwriterOperationsDelegate,
	statoblast_securityPool_commitments_SecurityPoolCommitmentIndex_SecurityPoolCommitmentIndex,
	statoblast_securityPool_capital_SecurityPoolCapitalFeeStreams_SecurityPoolCapitalFeeStreams,
	statoblast_securityPool_settlement_SecurityPoolClaimLedger_SecurityPoolClaimLedger,
	statoblast_securityPool_settlement_SecurityPoolCollateralCustody_SecurityPoolCollateralCustody,
	statoblast_securityPool_reporting_SecurityPoolReporterLedger_SecurityPoolReporterLedger,
	statoblast_securityPool_fork_SecurityPoolForkCoordinator_SecurityPoolForkCoordinator,
	statoblast_securityPool_repair_SecurityPoolRepairAuction_SecurityPoolRepairAuction,
	statoblast_tokens_ShareToken_ShareToken,
	Zoltar_Zoltar,
	ZoltarQuestionData_ZoltarQuestionData,
} from '../../../../types/contractArtifact'
import { once } from '../once'
import { objectEntries } from '../typescript'
import { getRepTokenAddress } from './zoltar'
import { boundCloneInitCode, priceFeedCloneBindings } from '../../../boundClones'

const ZERO_SALT: Hex = toHex(0, { size: 32 })
const MULTICALL3_BYTECODE = `0x${statoblast_Multicall3_Multicall3.evm.bytecode.object}` satisfies Hex
const MAINNET_WETH_ADDRESS = '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2' satisfies Address

const statoblastInitCodes = createStatoblastInitCodes(
	{
		escalationGameFactory: statoblast_factories_EscalationGameFactory_EscalationGameFactory,
		multicall3: statoblast_Multicall3_Multicall3,
		openOracle: statoblast_openOracle_OpenOracle_OpenOracle,
		sharedPoolPriceFeed: statoblast_oracle_SharedPoolPriceFeed_SharedPoolPriceFeed,
		securityPoolFactory: statoblast_factories_SecurityPoolFactory_SecurityPoolFactory,
		questionForker: statoblast_questions_QuestionForker_QuestionForker,
		securityPoolModules: {
			securityPoolUnderwriterLedgerImplementation: statoblast_securityPool_capital_SecurityPoolUnderwriterLedger_SecurityPoolUnderwriterLedger,
			securityPoolUnderwriterOperationsDelegate: statoblast_securityPool_capital_SecurityPoolUnderwriterOperationsDelegate_SecurityPoolUnderwriterOperationsDelegate,
			securityPoolCommitmentIndexImplementation: statoblast_securityPool_commitments_SecurityPoolCommitmentIndex_SecurityPoolCommitmentIndex,
			securityPoolCapitalFeeStreamsImplementation: statoblast_securityPool_capital_SecurityPoolCapitalFeeStreams_SecurityPoolCapitalFeeStreams,
			securityPoolClaimLedgerImplementation: statoblast_securityPool_settlement_SecurityPoolClaimLedger_SecurityPoolClaimLedger,
			securityPoolCollateralCustodyImplementation: statoblast_securityPool_settlement_SecurityPoolCollateralCustody_SecurityPoolCollateralCustody,
			securityPoolReporterLedgerImplementation: statoblast_securityPool_reporting_SecurityPoolReporterLedger_SecurityPoolReporterLedger,
			securityPoolForkCoordinatorImplementation: statoblast_securityPool_fork_SecurityPoolForkCoordinator_SecurityPoolForkCoordinator,
			securityPoolRepairAuctionImplementation: statoblast_securityPool_repair_SecurityPoolRepairAuction_SecurityPoolRepairAuction,
		},
		shareTokenFactory: statoblast_factories_ShareTokenFactory_ShareTokenFactory,
	},
	{ proxyDeployerAddress: addressString(PROXY_DEPLOYER_ADDRESS), zeroSalt: ZERO_SALT },
)

const { escalationGameFactoryByteCode, getSharedPoolPriceFeedImplementationByteCode, getSecurityPoolFactoryByteCode, getQuestionForkerByteCode, getSecurityPoolModuleByteCode, getShareTokenFactoryByteCode } = statoblastInitCodes

export { getSecurityPoolModuleByteCode, getSharedPoolPriceFeedImplementationByteCode }

export function getDeploymentStepAddresses() {
	return getDeploymentStatusReaderSteps().map(step => step.address)
}

function getDeploymentStatusReaderByteCode() {
	return encodeDeployData({
		abi: DeploymentStatusReader_DeploymentStatusReader.abi,
		bytecode: `0x${DeploymentStatusReader_DeploymentStatusReader.evm.bytecode.object}`,
		args: [getDeploymentStepAddresses()],
	})
}

const getZoltarInitCode = (zoltarQuestionDataAddress: Address): Hex =>
	(() => {
		return encodeDeployData({
			abi: Zoltar_Zoltar.abi,
			bytecode: `0x${Zoltar_Zoltar.evm.bytecode.object}`,
			args: [zoltarQuestionDataAddress, addressString(GENESIS_REPUTATION_TOKEN), DEFAULT_PROTOCOL_CONFIG.forkThresholdDivisor, DEFAULT_PROTOCOL_CONFIG.forkBurnDivisor],
		})
	})()

const getZoltarQuestionDataByteCode = (): Hex =>
	encodeDeployData({
		abi: ZoltarQuestionData_ZoltarQuestionData.abi,
		bytecode: `0x${ZoltarQuestionData_ZoltarQuestionData.evm.bytecode.object}`,
	})

const zoltarHelpers = createZoltarAddressHelpers({
	getZoltarInitCode,
	proxyDeployerAddress: addressString(PROXY_DEPLOYER_ADDRESS),
	zeroSalt: ZERO_SALT,
	zoltarQuestionDataBytecode: getZoltarQuestionDataByteCode,
})

// Deriving the addresses hashes every contract's init code, and tests ask for them on most calls.
const infraAddresses = once(statoblastInitCodes.createInfraContractAddresses(MAINNET_WETH_ADDRESS, zoltarHelpers))
export const getInfraContractAddresses = () => ({ ...infraAddresses() })

const { getDeploymentStatusReaderAddress } = createDeploymentStatusReaderAddressHelper({
	deploymentStatusReaderBytecode: getDeploymentStatusReaderByteCode,
	proxyDeployerAddress: addressString(PROXY_DEPLOYER_ADDRESS),
	zeroSalt: ZERO_SALT,
})

/** The address of `securityPool`'s price feed in `universeId`, known before the pool creates the feed. */
export const getPriceFeedAddress = (securityPool: Address, universeId: bigint) => {
	const infra = getInfraContractAddresses()
	const bindings = priceFeedCloneBindings({ securityPool, universeId, repToken: getRepTokenAddress(universeId) })
	const salt = keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [securityPool, universeId]))
	return getCreate2Address({ from: infra.securityPoolFactory, bytecode: boundCloneInitCode(infra.sharedPoolPriceFeedImplementation, bindings), salt })
}

export const { getQuestionLedgerAddresses } = createQuestionLedgerAddressHelper({
	// Every game is a clone of the implementation the escalation game factory's constructor created, binding its ledger.
	getEscalationGameInitCode: questionLedger => boundCloneInitCode(getCreateAddress({ from: getInfraContractAddresses().escalationGameFactory, nonce: 1n }), encodeAbiParameters([{ type: 'address' }], [questionLedger])),
	getInfraContracts: () => getInfraContractAddresses(),
	getPriceFeedAddress,
	getRepTokenAddress,
	getBoundCloneInitCode: boundCloneInitCode,
	getShareTokenInitCode: (securityPoolFactory, zoltarAddress, questionId) =>
		encodeDeployData({
			abi: statoblast_tokens_ShareToken_ShareToken.abi,
			bytecode: `0x${statoblast_tokens_ShareToken_ShareToken.evm.bytecode.object}`,
			args: [securityPoolFactory, zoltarAddress, questionId],
		}),
})

export async function loadDeploymentStatusReaderMask(client: Pick<WriteClient, 'readContract'>): Promise<bigint> {
	return BigInt(
		await client.readContract({
			abi: DeploymentStatusReader_DeploymentStatusReader.abi,
			functionName: 'getDeploymentMask',
			address: getDeploymentStatusReaderAddress(),
			args: [],
		}),
	)
}

export async function ensureDeploymentStatusReaderDeployed(client: WriteClient): Promise<void> {
	const deploymentStatusReaderAddress = getDeploymentStatusReaderAddress()
	if (await contractExists(client, deploymentStatusReaderAddress)) return
	const hash = await client.sendTransaction({ to: addressString(PROXY_DEPLOYER_ADDRESS), data: getDeploymentStatusReaderByteCode() })
	await client.waitForTransactionReceipt({ hash })
}

function getDeploymentStatusReaderSteps() {
	const infraContracts = getInfraContractAddresses()
	return [
		{ id: 'proxyDeployer', address: addressString(PROXY_DEPLOYER_ADDRESS) },
		{ id: 'multicall3', address: infraContracts.multicall3 },
		{ id: 'zoltarQuestionData', address: infraContracts.zoltarQuestionData },
		{ id: 'zoltar', address: infraContracts.zoltar },
		{ id: 'openOracle', address: infraContracts.openOracle },
		{ id: 'shareTokenFactory', address: infraContracts.shareTokenFactory },
		{ id: 'sharedPoolPriceFeedImplementation', address: infraContracts.sharedPoolPriceFeedImplementation },
		{ id: 'questionForker', address: infraContracts.questionForker },
		{ id: 'escalationGameFactory', address: infraContracts.escalationGameFactory },
		{ id: 'securityPoolFactory', address: infraContracts.securityPoolFactory },
		...SECURITY_POOL_MODULE_IDS.map(id => ({ id, address: infraContracts[id] })),
	] as const
}

type DeploymentStatusReaderStepId = ReturnType<typeof getDeploymentStatusReaderSteps>[number]['id']

function isDeploymentStatusReaderStepDeployed(deploymentMask: bigint, stepId: DeploymentStatusReaderStepId) {
	const bitIndex = getDeploymentStatusReaderSteps().findIndex(step => step.id === stepId)
	if (bitIndex === -1) throw new Error(`Unknown deployment status reader step: ${stepId}`)
	return (deploymentMask & (1n << BigInt(bitIndex))) !== 0n
}

async function getInfraDeployedInformation(client: WriteClient): Promise<{ [key in keyof ReturnType<typeof getInfraContractAddresses>]: boolean }> {
	const deploymentMask = await loadDeploymentStatusReaderMask(client)
	return {
		multicall3: isDeploymentStatusReaderStepDeployed(deploymentMask, 'multicall3'),
		openOracle: isDeploymentStatusReaderStepDeployed(deploymentMask, 'openOracle'),
		zoltar: isDeploymentStatusReaderStepDeployed(deploymentMask, 'zoltar'),
		shareTokenFactory: isDeploymentStatusReaderStepDeployed(deploymentMask, 'shareTokenFactory'),
		sharedPoolPriceFeedImplementation: isDeploymentStatusReaderStepDeployed(deploymentMask, 'sharedPoolPriceFeedImplementation'),
		questionForker: isDeploymentStatusReaderStepDeployed(deploymentMask, 'questionForker'),
		escalationGameFactory: isDeploymentStatusReaderStepDeployed(deploymentMask, 'escalationGameFactory'),
		zoltarQuestionData: isDeploymentStatusReaderStepDeployed(deploymentMask, 'zoltarQuestionData'),
		securityPoolFactory: isDeploymentStatusReaderStepDeployed(deploymentMask, 'securityPoolFactory'),
		...mapSecurityPoolModules(id => isDeploymentStatusReaderStepDeployed(deploymentMask, id)),
	}
}
export async function ensureInfraDeployed(client: WriteClient): Promise<void> {
	const contractAddresses = getInfraContractAddresses()

	const deployBytecode = async (label: string, bytecode: Hex) => {
		const hash = await client.sendTransaction({ to: addressString(PROXY_DEPLOYER_ADDRESS), data: bytecode })
		const receipt = await client.waitForTransactionReceipt({ hash })
		if (receipt.status === 'reverted') throw new Error(`infra deploy reverted while creating ${label}: ${hash}`)
	}

	await ensureDeploymentStatusReaderDeployed(client)
	const existence = await getInfraDeployedInformation(client)

	if (!existence['multicall3']) await deployBytecode('multicall3', MULTICALL3_BYTECODE)
	if (!existence['openOracle']) await deployBytecode('openOracle', `0x${statoblast_openOracle_OpenOracle_OpenOracle.evm.bytecode.object}`)
	if (!existence['zoltarQuestionData']) await deployBytecode('zoltarQuestionData', getZoltarQuestionDataByteCode())
	if (!existence['zoltar']) {
		const initCode = encodeDeployData({
			abi: Zoltar_Zoltar.abi,
			bytecode: `0x${Zoltar_Zoltar.evm.bytecode.object}`,
			args: [contractAddresses.zoltarQuestionData, addressString(GENESIS_REPUTATION_TOKEN), DEFAULT_PROTOCOL_CONFIG.forkThresholdDivisor, DEFAULT_PROTOCOL_CONFIG.forkBurnDivisor],
		})
		await deployBytecode('zoltar', initCode)
	}
	if (!existence['shareTokenFactory']) await deployBytecode('shareTokenFactory', getShareTokenFactoryByteCode(getInfraContractAddresses().zoltar))
	if (!existence['sharedPoolPriceFeedImplementation']) await deployBytecode('sharedPoolPriceFeedImplementation', getSharedPoolPriceFeedImplementationByteCode(MAINNET_WETH_ADDRESS, contractAddresses.openOracle))
	if (!existence['questionForker']) await deployBytecode('questionForker', getQuestionForkerByteCode(contractAddresses.zoltar))
	if (!existence['escalationGameFactory']) await deployBytecode('escalationGameFactory', escalationGameFactoryByteCode)
	if (!existence['securityPoolFactory']) await deployBytecode('securityPoolFactory', getSecurityPoolFactoryByteCode(contractAddresses))
	for (const id of SECURITY_POOL_MODULE_IDS) if (!existence[id]) await deployBytecode(id, getSecurityPoolModuleByteCode(id))

	for (const [name, contractAddress] of objectEntries(contractAddresses)) {
		if (!(await contractExists(client, contractAddress))) throw new Error(`${name} does not exist even though we deployed it`)
	}
	if (!(await contractExists(client, getDeploymentStatusReaderAddress()))) throw new Error('deploymentStatusReader does not exist even though we deployed it')
}
