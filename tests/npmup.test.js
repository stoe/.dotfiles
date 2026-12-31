import assert from 'node:assert/strict'
import {execFileSync, spawnSync} from 'node:child_process'
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {fileURLToPath} from 'node:url'

const functions = fileURLToPath(new URL('../config/fish/functions', import.meta.url))
const fish = execFileSync('fish', ['--no-config', '-c', 'status fish-path'], {
  encoding: 'utf8',
}).trim()

// WRAPPED mimics a private local override that routes npm through another tool
const driver = `
set -p fish_function_path "$FISH_HELPERS"
function section; end
function ok; printf '%s\\n' "$argv"; end
function abort; printf '%s\\n' "$argv" >&2; end
if test "$WRAPPED" = yes
    function npm; command wrap npm $argv; end
end
$argv
`

function run(t, args, {wrapped = false, outdated = 'none', wrapper = 'ok'} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dotfiles-npmup-'))
  t.after(() => rmSync(dir, {recursive: true, force: true}))

  const log = join(dir, 'calls')
  const tools = {
    wrap: `
printf 'wrap %s\\n' "$*" >> "$CALLS"
test "$WRAPPER" = ok || exit 1
exec "$@"`,
    npm: `
printf 'npm %s\\n' "$*" >> "$CALLS"
case "$1:$OUTDATED" in
    outdated:available)
        printf 'Package  Current  Wanted  Latest  Location  Depended by\\n'
        printf 'example  1.0.0    2.0.0  2.0.0   example   global\\n'
        exit 1 ;;
    --version:*) printf '12.2.3\\n' ;;
esac`,
    node: "printf 'v24.0.0\\n'",
  }
  for (const [name, body] of Object.entries(tools)) {
    writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`, {mode: 0o755})
  }
  writeFileSync(log, '')

  const result = spawnSync(fish, ['--no-config', '-c', driver, ...args], {
    env: {
      PATH: `${dir}:/usr/bin:/bin`,
      HOME: dir,
      FISH_HELPERS: functions,
      WRAPPED: wrapped ? 'yes' : 'no',
      OUTDATED: outdated,
      WRAPPER: wrapper,
      CALLS: log,
    },
    encoding: 'utf8',
  })
  assert.ifError(result.error)
  return {...result, calls: readFileSync(log, 'utf8')}
}

test('npmup uses a local npm wrapper and skips default registry diagnostics', t => {
  const {status, calls, stdout} = run(t, ['npmup', '-y'], {wrapped: true, outdated: 'available'})
  assert.equal(status, 0)
  assert.equal(calls.match(/^wrap npm outdated /gm)?.length, 1)
  assert.match(calls, /^wrap npm update --global /m)
  assert.match(calls, /^wrap npm doctor environment cache$/m)
  assert.doesNotMatch(calls, /\b(?:ping|registry)\b/)
  assert.match(stdout, /Outdated packages: 1/)
})

test('npmup reports a failed lookup without fallback or a success message', t => {
  const {status, calls, stdout, stderr} = run(t, ['npmup', '-y'], {wrapped: true, wrapper: 'error'})
  assert.equal(status, 1)
  assert.equal(calls, 'wrap npm outdated --global --depth=0\n')
  assert.doesNotMatch(stdout, /up to date|DONE/i)
  assert.match(stderr, /Could not check for outdated global npm packages/)
})

test('npmup keeps the default registry diagnostics without a wrapper', t => {
  const {status, calls} = run(t, ['npmup'])
  assert.equal(status, 0)
  assert.doesNotMatch(calls, /^wrap /m)
  assert.match(calls, /^npm doctor ping registry environment cache$/m)
})
