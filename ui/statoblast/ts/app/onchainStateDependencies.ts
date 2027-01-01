import { getStatoblastUiDeploymentSteps, loadDeploymentStatusReaderSnapshot, loadErc20Balance } from '@zoltar/ui-statoblast-shared/protocol/deployment.js'
import { getWethAddress } from '@zoltar/ui-zoltar-shared/protocol/uniswapQuoter.js'

export const onchainStateDependencies = { getDeploymentSteps: getStatoblastUiDeploymentSteps, getWethAddress, loadDeploymentStatusReaderSnapshot, loadErc20Balance }
