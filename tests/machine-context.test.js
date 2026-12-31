import assert from 'node:assert/strict'
import {execFileSync, spawnSync} from 'node:child_process'
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {fileURLToPath} from 'node:url'

const helper = fileURLToPath(new URL('../config/fish/functions/machine_context.fish', import.meta.url))
const fish = execFileSync('fish', ['--no-config', '-c', 'status fish-path'], {
  encoding: 'utf8',
}).trim()

function run(t, script, {host = 'Work-Mac.local', op = 'none', env = {}} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dotfiles-machine-'))
  t.after(() => rmSync(dir, {recursive: true, force: true}))

  const log = join(dir, 'calls')
  const tools = {
    hostname: 'if [ "$1" = -s ]; then printf "%s\\n" "${HOST%%.*}"; else printf "%s\\n" "$HOST"; fi',
    op: `
printf 'op %s\\n' "$*" >> "$CALLS"
case "$1:$OP" in
    whoami:signedin) exit 0 ;;
    whoami:*) exit 1 ;;
    read:signedin) case "$2" in *WORK*) echo WORK-MAC ;; *) echo home-mac ;; esac ;;
esac`,
  }
  for (const [name, body] of Object.entries(tools)) {
    writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`, {mode: 0o755})
  }
  writeFileSync(log, '')

  const result = spawnSync(fish, ['--no-config', '-c', `source "$HELPER"; ${script}`], {
    env: {PATH: `${dir}:/usr/bin:/bin`, HOME: dir, HELPER: helper, HOST: host, OP: op, CALLS: log, ...env},
    encoding: 'utf8',
  })
  assert.ifError(result.error)
  return {...result, calls: readFileSync(log, 'utf8')}
}

const cached = {WORK_MACHINE_NAME: 'work-mac', PERSONAL_MACHINE_NAME: 'Home-Mac'}

test('cached names match the full or short hostname case-insensitively', t => {
  assert.equal(run(t, 'machine_context', {env: cached}).stdout, 'work\n')
  const personal = run(t, 'machine_context', {host: 'home-mac', env: cached})
  assert.equal(personal.stdout, 'personal\n')
  assert.equal(personal.calls, '')
})

test('unknown or ambiguous hosts print nothing and fail', t => {
  const unknown = run(t, 'machine_context', {host: 'other', env: cached})
  assert.equal(unknown.status, 1)
  assert.equal(unknown.stdout, '')
  const both = run(t, 'machine_context', {env: {WORK_MACHINE_NAME: 'work-mac', PERSONAL_MACHINE_NAME: 'WORK-MAC'}})
  assert.equal(both.status, 1)
  assert.match(both.stderr, /matches both/)
})

test('missing names are read from 1Password once and cached', t => {
  const {stdout, calls} = run(t, 'machine_context; machine_context', {op: 'signedin'})
  assert.equal(stdout, 'work\nwork\n')
  assert.equal(calls.match(/^op read /gm)?.length, 2)
})

test('signed-out 1Password is never read or prompted without --signin', t => {
  const {status, stdout, calls} = run(t, 'machine_context')
  assert.equal(status, 1)
  assert.equal(stdout, '')
  assert.equal(calls, 'op whoami\n')
})
