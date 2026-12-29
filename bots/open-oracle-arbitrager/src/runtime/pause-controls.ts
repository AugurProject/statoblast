import type { Configuration } from '#config/configuration'
import type { PersistedOperatorSettings } from '#config/settings-store'
import { PAUSE_NOT_SAVED, RESUME_REQUIRES_CONFIGURED_CHAIN, RESUME_SUPERSEDED } from '#state/executor-deployment-recovery'
import { recordOperation, type OperatorState } from '#state/operator-state'
import { operatorStatusAfterPause, type SyncCursor } from '@zoltar/bot-shared/monitoring/block-sync'
import { errorMessage } from '@zoltar/core-shared/errors/errorMessage'
import { requireNoPendingExecutorDeployment } from './executor-deployment-control.ts'
import type { PendingOperatorUpdates } from './pending-operator-updates.ts'

/** Pause takes effect before its save is queued and survives a failed save; Resume waits for its save and the next scan boundary. */
export function createPauseControls(parameters: {
	config: Configuration
	getCursor: () => SyncCursor | undefined
	pending: PendingOperatorUpdates
	persistFocusedSettings: (update: (settings: PersistedOperatorSettings) => PersistedOperatorSettings) => Promise<PersistedOperatorSettings>
	queueSettingsUpdate: <T>(update: () => Promise<T>) => Promise<T>
	state: OperatorState
}) {
	const { config, pending, persistFocusedSettings, queueSettingsUpdate, state } = parameters
	/** Counts pause requests, so a resume requested before the latest pause can tell that it was overtaken. */
	let pauseRequests = 0
	/** A requested pause holds in this process while the settings file may still say that the bot runs. */
	let unsaved = false
	const markSaved = () => {
		unsaved = false
		state.pauseNotSaved = undefined
	}
	const pause = async () => {
		pauseRequests += 1
		unsaved = true
		// These also override a resume that is saved but still waiting for the scan boundary or for startup validation.
		config.paused = true
		pending.paused = true
		state.paused = true
		state.status = operatorStatusAfterPause(true, parameters.getCursor()?.initial === false, state.lastError !== undefined)
		try {
			await queueSettingsUpdate(() => persistFocusedSettings(settings => ({ ...settings, paused: true })))
		} catch (error) {
			// A completed chain switch refuses further saves, but it saved both chain profiles paused.
			if (!pending.profileSwitch) {
				state.pauseNotSaved = true
				recordOperation(state, {
					category: 'configuration',
					details: undefined,
					level: 'error',
					message: 'Operator paused, but the pause was not saved',
					reason: 'Execution stopped immediately; a restart may resume it because the settings file could not be updated',
					reportId: undefined,
				})
				throw new Error(`${PAUSE_NOT_SAVED} ${errorMessage(error)}`, { cause: error })
			}
		}
		recordOperation(state, {
			category: 'configuration',
			details: undefined,
			level: 'info',
			message: 'Operator paused',
			reason: 'Execution stopped immediately and the preference was saved',
			reportId: undefined,
		})
	}
	const resume = () => {
		const requestedAfter = pauseRequests
		const requireNoNewerPause = () => {
			if (requestedAfter !== pauseRequests) throw new Error(RESUME_SUPERSEDED)
		}
		return queueSettingsUpdate(async () => {
			requireNoNewerPause()
			if (!config.networkConfigured) throw new Error(RESUME_REQUIRES_CONFIGURED_CHAIN)
			await requireNoPendingExecutorDeployment(config.settingsFile, config.network.name)
			await persistFocusedSettings(settings => ({ ...settings, paused: false }))
			// A pause requested during that save has its own save queued behind this one.
			requireNoNewerPause()
			markSaved()
			pending.paused = false
			recordOperation(state, {
				category: 'configuration',
				details: undefined,
				level: 'info',
				message: 'Operator resume queued',
				reason: 'Saved and queued for the next scan boundary',
				reportId: undefined,
			})
		})
	}
	return {
		/** Tells the controls that the settings file now says paused, whichever save wrote it. */
		pauseSaved: markSaved,
		pauseIsUnsaved: () => unsaved,
		setPaused: (paused: boolean) => (paused ? pause() : resume()),
	}
}
