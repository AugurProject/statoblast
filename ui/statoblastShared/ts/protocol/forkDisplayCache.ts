import type { Address } from '@zoltar/core-shared/evm/ethereum'
import type { SecurityPoolForkSnapshot } from '@zoltar/statoblast-shared/statoblast/securityPool'
import { decodeStoredValue } from '@zoltar/ui-core-shared/lib/storedValueReader.js'
import type { NetworkProfile } from '@zoltar/ui-core-shared/wallet/networkProfile.js'
import { statoblastDisplayCache } from './statoblastPageCache.js'

type BranchProgress = Pick<NonNullable<SecurityPoolForkSnapshot['branch']>, 'universeId' | 'outcomeIndex' | 'prepared' | 'started' | 'ready' | 'parentCash'>
export type ForkPageDisplay = Pick<SecurityPoolForkSnapshot, 'chainId' | 'securityPool' | 'owner' | 'universeId' | 'timestamp' | 'forkTime' | 'choiceDeadline' | 'pricingDeadline' | 'activationDeadline' | 'choice'> & { branch: BranchProgress | undefined }

export function forkDisplayCache(profile: NetworkProfile, securityPool: Address, owner: Address, universeId: bigint, outcomeIndex?: bigint) {
	return statoblastDisplayCache<ForkPageDisplay>(profile, { universeId, owner, page: `fork:${securityPool.toLowerCase()}:${outcomeIndex ?? 'chosen'}` }, value =>
		decodeStoredValue(value, read => {
			const choice = read.record('choice')
			return {
				chainId: profile.chain.id,
				securityPool,
				owner,
				universeId,
				timestamp: read.bigint('timestamp'),
				forkTime: read.bigint('forkTime'),
				choiceDeadline: read.bigint('choiceDeadline'),
				pricingDeadline: read.bigint('pricingDeadline'),
				activationDeadline: read.bigint('activationDeadline'),
				choice: { recorded: choice.boolean('recorded'), outcomeIndex: choice.bigint('outcomeIndex') },
				branch: read.optional('branch', key => {
					const branch = read.record(key)
					return { universeId: branch.bigint('universeId'), outcomeIndex: branch.bigint('outcomeIndex'), prepared: branch.boolean('prepared'), started: branch.boolean('started'), ready: branch.boolean('ready'), parentCash: branch.bigint('parentCash') }
				}),
			}
		}),
	)
}
