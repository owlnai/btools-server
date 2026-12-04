import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export const loadFixture = (name: string) => new Uint8Array(readFileSync(join(import.meta.dirname, 'fixtures', name)))
