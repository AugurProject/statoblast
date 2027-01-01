import { expect, test } from 'bun:test'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { dockerInstructions, parseDockerfile, requireDockerStage, shellCommandSegments } from '../../../../../tooling/testing/packaging-parsers.ts'

const tradingRoot = join(import.meta.dir, '..', '..', '..')

test('the standalone image builds the production trading UI from the repository-root context', async () => {
	const stages = parseDockerfile(await readFile(join(tradingRoot, '..', 'Dockerfile'), 'utf8'))
	expect(dockerInstructions(requireDockerStage(stages, 'trading-builder'), 'RUN').flatMap(shellCommandSegments)).toContain('bun ../../tooling/ui/production.mts trading')
	const command = (await Bun.file(join(tradingRoot, 'package.json')).json()).scripts['docker:build']
	expect(command).toBeString()
	expect(shellCommandSegments(command)).toEqual(['docker build --file ../Dockerfile --target local-runtime-trading --tag zoltar-trading ../..'])
})
