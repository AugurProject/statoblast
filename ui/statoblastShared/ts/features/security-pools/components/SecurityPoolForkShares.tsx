import { useId, useState } from 'preact/hooks'
import { zeroAddress } from '@zoltar/core-shared/evm/ethereum'
import { CurrencyValue } from '@zoltar/ui-core-shared/components/CurrencyValue.js'
import { MetricField } from '@zoltar/ui-core-shared/components/MetricField.js'
import { RetryableNotice } from '@zoltar/ui-core-shared/components/RetryableNotice.js'
import { SectionBlock } from '@zoltar/ui-core-shared/components/SectionBlock.js'
import * as common from '@zoltar/ui-core-shared/copy/common.js'
import { useFavorites } from '@zoltar/ui-core-shared/hooks/useLocalEntities.js'
import { getActiveNetworkProfile } from '@zoltar/ui-core-shared/lib/activeEnvironment.js'
import { abbreviateAddress, sameAddress } from '@zoltar/ui-core-shared/lib/address.js'
import { formatQuestionIdHex } from '@zoltar/ui-core-shared/lib/questionId.js'
import type { MarketDetails } from '@zoltar/ui-core-shared/types/contracts.js'
import * as pageCopy from '../../../copy/securityPoolForkPage.js'
import * as copy from '../../../copy/securityPoolSharedFork.js'
import { tryAgain } from '../../../copy/securityPoolPage.js'
import { designQuestionId } from '../../../lib/routing.js'
import type { SecurityPoolAccountSnapshot } from '../../../protocol/securityPool.js'
import { statoblastDisplayCache } from '../../../protocol/statoblastPageCache.js'
import { decodeWatchlistRows, parseWatchlistEntity } from '../../../protocol/watchlistRows.js'
import type { useSecurityPoolSharedFork } from '../hooks/useSecurityPoolSharedFork.js'
import { SecurityPoolButton, SecurityPoolInput, type SecurityPoolActions } from './SecurityPoolControls.js'

type Model = ReturnType<typeof useSecurityPoolSharedFork>
type ForkQuestionTitle = Pick<MarketDetails, 'questionId' | 'title'>

const questionIdOption = 'question-id'

function ForkQuestionPicker({ model, snapshot, disabled, forkQuestion }: { model: Model; snapshot: SecurityPoolAccountSnapshot | undefined; disabled: boolean; forkQuestion: ForkQuestionTitle | undefined }) {
	const [manual, setManual] = useState(false)
	const [draft, setDraft] = useState('')
	const saved = useFavorites('statoblast', 'question')
	const questions = saved.entries.flatMap(item => {
		const entry = parseWatchlistEntity(item.id, 'question')
		return entry?.kind === 'question' && sameAddress(entry.pool, snapshot?.securityPool) ? [{ ...entry, label: item.label }] : []
	})
	const universeId = model.displayedState?.universeId ?? snapshot?.universeId
	const owner = snapshot?.owner === zeroAddress ? undefined : snapshot?.owner
	const rows = universeId === undefined ? undefined : statoblastDisplayCache(getActiveNetworkProfile(), { universeId, owner, page: 'watchlist' }, decodeWatchlistRows).read()?.value
	const forkQuestionId = forkQuestion === undefined ? undefined : designQuestionId(forkQuestion.questionId)
	const selectedId = designQuestionId(model.questionInput)
	const selectedFromDevice = questions.some(question => question.questionId === selectedId)
	const showIdInput = manual || questions.length === 0 || (selectedId !== undefined && !selectedFromDevice)
	const idInput = draft || model.questionInput
	const id = designQuestionId(idInput.trim())
	return (
		<div className='statoblast-fork-question-picker'>
			<label className='field'>
				<span>{pageCopy.forkQuestion}</span>
				<select
					value={showIdInput ? questionIdOption : model.questionInput}
					disabled={disabled}
					onChange={event => {
						const value = event.currentTarget.value
						if (value === questionIdOption) {
							setManual(true)
							model.setQuestion('')
							return
						}
						setManual(false)
						model.setQuestion(value)
					}}
				>
					<option value=''>{pageCopy.chooseForkQuestion}</option>
					{questions.map(question => {
						const questionId = formatQuestionIdHex(question.questionId)
						const cachedTitle = rows?.find(row => row.entity.id === question.id)?.question?.marketDetails.title
						const knownForkTitle = question.questionId === forkQuestionId ? forkQuestion?.title : undefined
						return (
							<option key={question.id} value={questionId}>
								{question.label || cachedTitle || knownForkTitle || abbreviateAddress(questionId, 12, 10)}
							</option>
						)
					})}
					<option value={questionIdOption}>{pageCopy.useQuestionId}</option>
				</select>
			</label>
			{showIdInput && (
				<form
					onSubmit={event => {
						event.preventDefault()
						if (id === undefined || disabled) return
						setDraft(formatQuestionIdHex(id))
						model.setQuestion(formatQuestionIdHex(id))
					}}
				>
					<SecurityPoolInput
						label={copy.question}
						value={idInput}
						onChange={value => {
							setDraft(value)
							if (designQuestionId(value.trim()) !== selectedId) model.setQuestion('')
						}}
						disabled={disabled}
						hint={pageCopy.questionIdHint}
						action={
							<button type='submit' disabled={id === undefined || disabled}>
								{common.openPool}
							</button>
						}
					/>
				</form>
			)}
		</div>
	)
}

/** What a fork does to share holders here: the collateral the selected branch receives, and the rare step that lets shares pass through this universe. */
export function SecurityPoolForkShares({ model, actions, snapshot, forkQuestion }: { model: Model; actions: Pick<SecurityPoolActions, 'scope' | 'busy'>; snapshot: SecurityPoolAccountSnapshot | undefined; forkQuestion?: ForkQuestionTitle | undefined }) {
	const disabled = actions.busy !== undefined
	const questionErrorId = useId()
	const errorStatesReason = !disabled && model.questionError !== undefined && model.prepareReason === model.questionError
	return (
		<SectionBlock title={pageCopy.sharesAndCollateral}>
			<p className='detail'>{pageCopy.sharesExplanation}</p>
			{model.carriedCollateral !== undefined && (
				<>
					<div className='workflow-metric-grid'>
						<MetricField label={pageCopy.carriedCollateral}>
							<CurrencyValue value={model.carriedCollateral} units={snapshot?.collateral.decimals ?? 18} suffix={snapshot?.collateral.symbol ?? ''} />
						</MetricField>
					</div>
					{!model.carriedCollateralFinal && <p className='detail'>{pageCopy.carriedCollateralProjection}</p>}
				</>
			)}
			<details className='statoblast-fork-question'>
				<summary>{pageCopy.prepareQuestionDisclosure}</summary>
				<p className='detail'>{pageCopy.prepareQuestionExplanation}</p>
				<ForkQuestionPicker key={`${snapshot?.securityPool}:${snapshot?.owner}:${model.sourceInput}`} model={model} snapshot={snapshot} disabled={disabled} forkQuestion={forkQuestion} />
				<div id={questionErrorId}>
					<RetryableNotice message={model.questionError} onRetry={model.retryQuestion} retryLabel={tryAgain} disabled={disabled} />
				</div>
				<SecurityPoolButton model={actions} action='prepareSecurityPoolForkQuestion' label={copy.prepare} pendingLabel={copy.preparing} reason={model.prepareReason} sharedReasonId={errorStatesReason ? questionErrorId : undefined} onClick={model.prepare} />
			</details>
		</SectionBlock>
	)
}
