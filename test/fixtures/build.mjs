// Rebuilds the binary fixtures from src/*.model.json with Rojo.
import { execFileSync } from 'node:child_process'
import { readdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'

const dir = import.meta.dirname
for (const file of readdirSync(join(dir, 'src'))) {
  const name = file.replace('.model.json', '')
  const project = join(dir, `${name}.project.json`)
  writeFileSync(project, JSON.stringify({ name, tree: { $path: `src/${file}` } }))
  execFileSync('rojo', ['build', project, '-o', join(dir, `${name}.rbxm`)], { stdio: 'inherit' })
  rmSync(project)
}
