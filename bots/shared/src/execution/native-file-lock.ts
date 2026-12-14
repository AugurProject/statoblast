import { constants as osConstants } from 'node:os'
import { getSystemErrorName } from 'node:util'
import { dlopen, read } from 'bun:ffi'

function platformFlockCandidates() {
	if (process.platform === 'darwin') return ['/usr/lib/libSystem.B.dylib']
	if (process.platform !== 'linux') return []
	let architectureLibraries: string[] = []
	if (process.arch === 'x64') architectureLibraries = ['/lib/libc.musl-x86_64.so.1', '/lib/ld-musl-x86_64.so.1']
	else if (process.arch === 'arm64') architectureLibraries = ['/lib/libc.musl-aarch64.so.1', '/lib/ld-musl-aarch64.so.1']
	return ['libc.so.6', ...architectureLibraries]
}

const nativeFlockCandidates = platformFlockCandidates()

let nativeFlock: ((fileDescriptor: number) => boolean) | undefined

export function tryNativeFileLock(fileDescriptor: number) {
	if (nativeFlock === undefined) {
		const failures: unknown[] = []
		for (const candidate of nativeFlockCandidates) {
			try {
				const errnoSymbol = process.platform === 'darwin' ? '__error' : '__errno_location'
				const library = dlopen(candidate, {
					flock: { args: ['i32', 'i32'], returns: 'i32' },
					[errnoSymbol]: { args: [], returns: 'ptr' },
				})
				const errnoLocation = library.symbols[errnoSymbol]
				if (errnoLocation === undefined) throw new Error('Missing native errno accessor')
				nativeFlock = descriptor => {
					// Resolve thread-local errno before flock so no other native call can overwrite the failure.
					const errno = errnoLocation()
					if (!errno) throw new Error('Native process locking cannot read errno')
					if (library.symbols.flock(descriptor, 6) === 0) return true
					const error = read.i32(errno)
					if (error === osConstants.errno.EWOULDBLOCK) return false
					throw new Error(`Native process lock failed: ${error > 0 ? getSystemErrorName(-error) : 'unknown errno'}`)
				}
				break
			} catch (error) {
				failures.push(error)
			}
		}
		if (nativeFlock === undefined) throw new AggregateError(failures, 'Native process locking is unavailable on this platform')
	}
	return nativeFlock(fileDescriptor)
}
