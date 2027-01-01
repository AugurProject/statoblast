import { describe, expect, test } from 'bun:test'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { repositoryRoot } from '../repo/root.mts'
import { expectComposeLauncher } from '../testing/packaging-parsers.ts'

const apps = [
	{ id: 'zoltar', port: 8012, containerPort: 8012 },
	{ id: 'statoblast', port: 8011, containerPort: 8011 },
	{ id: 'openoracle', port: 4143, containerPort: 4143 },
	{ id: 'trading', port: 4163, containerPort: 8080 },
] as const

describe('local UI Docker launchers', () => {
	for (const app of apps) {
		test(`${app.id} builds and serves its production UI`, async () => {
			const appRoot = join(repositoryRoot, 'ui', app.id)
			const compose = Bun.YAML.parse(await readFile(join(appRoot, 'compose.yaml'), 'utf8'))

			expect(compose).toEqual(
				expect.objectContaining({
					name: app.id === 'zoltar' ? 'zoltar-ui' : `zoltar-${app.id}`,
					networks: { default: { external: true, name: 'zoltar' } },
					services: {
						[app.id]: expect.objectContaining({
							build: { context: '../..', dockerfile: 'ui/Dockerfile', target: `local-runtime-${app.id}` },
							environment: { UI_APP: app.id },
							ports: [`127.0.0.1:${app.port.toString()}:${app.containerPort.toString()}`],
						}),
					},
				}),
			)
			const projectName = app.id === 'zoltar' ? 'zoltar-ui' : `zoltar-${app.id}`
			await expectComposeLauncher(join(appRoot, 'start.bat'), { compose: `docker compose --file compose.yaml --project-name ${projectName}`, service: app.id })
		})
	}
})
