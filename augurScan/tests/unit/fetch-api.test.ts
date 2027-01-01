import { expect, test } from 'bun:test'
import { fetchApi } from '../../browser/fetch-api.ts'

test('rejects malformed successful responses instead of returning empty data', async () => {
	await expect(fetchApi('data:application/json,invalid')).rejects.toThrow('JSON Parse error')
	expect(await fetchApi('data:application/json,%7B%7D')).toEqual({})
})
