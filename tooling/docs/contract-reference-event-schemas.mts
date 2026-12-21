export const documentedEventSchemas: Array<{ name: string; parameters: string; sourcePath: string }> = [
	{
		name: 'OrdinarySettlementInitialized',
		parameters: 'BinaryOutcomes.BinaryOutcome indexed outcome,uint256 winningPrincipalAttoRep,uint256 reservedAttoRep',
		sourcePath: 'solidity/contracts/statoblast/interfaces/IEscalationGame.sol',
	},
	{
		name: 'Transfer',
		parameters: 'address indexed from,address indexed to,uint256 value',
		sourcePath: 'solidity/contracts/IERC20.sol',
	},
	{
		name: 'Approval',
		parameters: 'address indexed owner,address indexed spender,uint256 value',
		sourcePath: 'solidity/contracts/IERC20.sol',
	},
	{
		name: 'TransferSingle',
		parameters: 'address indexed operator,address indexed from,address indexed to,uint256 id,uint256 value',
		sourcePath: 'solidity/contracts/statoblast/interfaces/IERC1155.sol',
	},
	{
		name: 'TransferBatch',
		parameters: 'address indexed operator,address indexed from,address indexed to,uint256[] ids,uint256[] values',
		sourcePath: 'solidity/contracts/statoblast/interfaces/IERC1155.sol',
	},
	{
		name: 'ApprovalForAll',
		parameters: 'address indexed owner,address indexed operator,bool approved',
		sourcePath: 'solidity/contracts/statoblast/interfaces/IERC1155.sol',
	},
	{
		name: 'QuestionCreated',
		parameters: 'uint256 indexed questionId,uint256 createdTimestamp,QuestionData questionData,string[] outcomeOptions',
		sourcePath: 'solidity/contracts/ZoltarQuestionData.sol',
	},
	{
		name: 'DeployChild',
		parameters: 'address deployer,uint256 indexed universeId,uint256 indexed outcomeIndex,uint256 indexed childUniverseId,ReputationToken childReputationToken,uint256 childUniverseTheoreticalSupplyAttoRep',
		sourcePath: 'solidity/contracts/Zoltar.sol',
	},
	{
		name: 'SharedPriceFeedRegistered',
		parameters: 'address indexed securityPool,uint256 indexed universeId,address indexed priceFeed',
		sourcePath: 'solidity/contracts/statoblast/factories/SecurityPoolFactory.sol',
	},
	{
		name: 'DeployQuestionLedger',
		parameters: 'IQuestionLedger indexed questionLedger,SharedPoolPriceFeed priceFeed,IShareToken shareToken,IQuestionLedger indexed parent,uint256 indexed universeId,uint256 questionId,uint256 statoblastSecurityMultiplierBps,uint256 initialReportPriorityFeeAttoEthPerGas',
		sourcePath: 'solidity/contracts/statoblast/factories/SecurityPoolFactory.sol',
	},
	{
		name: 'ReputationTokenInitialized',
		parameters: 'uint256 indexed universeId,uint256 indexed repNumber,string name,string symbol,uint256 totalTheoreticalSupplyAttoRep',
		sourcePath: 'solidity/contracts/ReputationToken.sol',
	},
	{
		name: 'Burn',
		parameters: 'address indexed account,uint256 valueAttoRep,uint256 totalTheoreticalSupplyAttoRep',
		sourcePath: 'solidity/contracts/ReputationToken.sol',
	},
	{
		name: 'AuthorizationUsed',
		parameters: 'address indexed authorizer,bytes32 indexed nonce',
		sourcePath: 'solidity/contracts/vendor/authorization/ERC20Authorization.sol',
	},
	{
		name: 'AuthorizationCanceled',
		parameters: 'address indexed authorizer,bytes32 indexed nonce',
		sourcePath: 'solidity/contracts/vendor/authorization/ERC20Authorization.sol',
	},
	{
		name: 'SystemStateSet',
		parameters: 'SystemState systemState',
		sourcePath: 'solidity/contracts/statoblast/questions/QuestionLedger.sol',
	},
	{
		name: 'VaultEscrowUpdated',
		parameters: 'address indexed vault,uint256 disputeStakedRepByVaultAttoRep',
		sourcePath: 'solidity/contracts/statoblast/escalation/EscalationGame.sol',
	},
]
export const delegateEventDeclarationMirrors: Array<{ name: string; sourcePath: string }> = []
export const assemblyEventEmissions: Array<{ dataArguments: string; indexedArguments: string; name: string; signature: string; signatureConstant: string; sourcePath: string }> = []
export const referencedEventAbiFingerprint = '480e7cb0a626c4e49baeecf35ea3f4863cea5bd4a36a3467e285f1a5ae434ae4'
