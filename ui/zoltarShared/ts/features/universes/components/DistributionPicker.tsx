import { useState } from 'preact/hooks'
import { decodeAnswer, encodeAnswer } from '@zoltar/zoltar-shared/questions/constantSum'
import { FormInput } from '@zoltar/ui-core-shared/components/FormInput.js'
import { OnChainText } from '@zoltar/ui-core-shared/components/OnChainText.js'
import { UserMessage } from '@zoltar/ui-core-shared/components/UserMessage.js'
import * as commonCopy from '@zoltar/ui-core-shared/copy/common.js'
import * as marketCopy from '../../../copy/market.js'

type Props = {
	labels: readonly string[]
	ticks: bigint
	answer: bigint | undefined
	onChange: (answer: bigint | undefined) => void
	disabled: boolean
}

/** Preserve an incomplete split locally while clearing the actionable rank. */
export function DistributionPicker({ labels, ticks, answer, onChange, disabled }: Props) {
	const [draft, setDraft] = useState<string[]>()
	const invalid = answer === 0n
	const values = answer === undefined ? (draft ?? labels.map(() => '0')) : decodeAnswer(ticks, labels.length, answer).slice(1).map(String)
	const parse = (input: string) => (/^\d{1,78}$/.test(input) ? BigInt(input) : undefined)
	const total = values.reduce((sum, value) => sum + (parse(value) ?? 0n), 0n)
	function change(index: number, input: string) {
		const next = values.map((value, i) => (i === index ? input : value))
		setDraft(next)
		const weights = next.map(parse).filter(value => value !== undefined)
		onChange(weights.length === labels.length && weights.reduce((sum, value) => sum + value, 0n) === ticks ? encodeAnswer(ticks, [0n, ...weights]) : undefined)
	}
	return (
		<fieldset className='form-grid' disabled={disabled}>
			<legend>{marketCopy.outcomeWeights}</legend>
			{labels.map((label, index) => (
				<label key={label} className='field'>
					<OnChainText text={label} />
					<FormInput inputMode='numeric' disabled={invalid} value={values[index]} invalid={!invalid && parse(values[index] ?? '') === undefined} onInput={event => change(index, event.currentTarget.value)} />
				</label>
			))}
			<label className='scalar-invalid-toggle'>
				<input type='checkbox' checked={invalid} onChange={event => onChange(event.currentTarget.checked ? 0n : 1n)} />
				<span>{commonCopy.invalid}</span>
			</label>
			<UserMessage placement='field' announcement='polite' tone={answer === undefined ? 'warning' : 'neutral'} detail={marketCopy.weightTotal(invalid ? ticks : total, ticks)} />
		</fieldset>
	)
}
