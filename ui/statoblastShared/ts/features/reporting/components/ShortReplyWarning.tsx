import { UserMessage } from '@zoltar/ui-core-shared/components/UserMessage.js'
import * as reportingCopy from '../../../copy/reporting.js'
import type { ShortReply } from '../lib/reporting.js'
import { RepAmount } from './RepAmount.js'

/** Warns that a side could be overtaken with less than 24 hours left to reply, and names the REP that would restore them. */
export function ShortReplyWarning({ shortReply: { seconds, topUpAttoRep } }: { shortReply: ShortReply }) {
	return <UserMessage tone='warning' detail={reportingCopy.replyWarning(seconds, topUpAttoRep === undefined ? undefined : <RepAmount rounding='up' value={topUpAttoRep} />)} />
}
