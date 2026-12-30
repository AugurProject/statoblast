/** Errors shaped like the ones RPC client libraries throw; the indexer classifies failures by name, status, code and message. */
export class BaseError extends Error {
	constructor(message: string, options: { cause?: unknown; name?: string } = {}) {
		super(message, options.cause === undefined ? undefined : { cause: options.cause })
		this.name = options.name ?? 'BaseError'
	}
}

export class ContractFunctionExecutionError extends Error {
	constructor(cause: Error, _options?: unknown) {
		super('Contract function execution failed', { cause })
		this.name = 'ContractFunctionExecutionError'
	}
}

export class HttpRequestError extends Error {
	readonly details: string
	override readonly status: number

	constructor(options: { details: string; status: number; url: string }) {
		super(options.details)
		this.name = 'HttpRequestError'
		this.details = options.details
		this.status = options.status
	}
}

export class RpcRequestError extends Error {
	readonly code: number
	readonly details: string

	constructor(options: { body: unknown; error: { code: number; message: string }; url: string }) {
		super(options.error.message)
		this.name = 'RpcRequestError'
		this.code = options.error.code
		this.details = options.error.message
	}
}

export class TimeoutError extends Error {
	constructor(_options?: unknown) {
		super('The request took too long to respond.')
		this.name = 'TimeoutError'
	}
}
