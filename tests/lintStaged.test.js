import assert from 'node:assert/strict'
import {execFileSync, spawnSync} from 'node:child_process'
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {fileURLToPath} from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const binary = join(root, 'node_modules', '.bin', 'lint-staged')
const config = join(root, 'lint-staged.config.js')

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dotfiles-staged-test-'))
  t.after(() => rmSync(dir, {recursive: true, force: true}))
  const env = {
    ...process.env,
    CI: '',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    PATH: `${join(root, 'node_modules', '.bin')}:${process.env.PATH}`,
  }
  delete env.GIT_DIR
  delete env.GIT_WORK_TREE
  delete env.GIT_INDEX_FILE
  const git = (...args) => execFileSync('git', args, {cwd: dir, env, encoding: 'utf8'})
  git('init', '--quiet')
  writeFileSync(join(dir, 'baseline'), 'initial\n')
  git('add', '--', 'baseline')
  git(
    '-c',
    'user.name=Example',
    '-c',
    'user.email=example@example.test',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '--quiet',
    '-m',
    'Initial',
  )
  return {
    dir,
    env,
    git,
    run: () => spawnSync(binary, ['--config', config, '--allow-empty'], {cwd: dir, env, encoding: 'utf8'}),
  }
}

test('formats staged Fish changes without staging unrelated worktree edits', t => {
  const {dir, git, run} = fixture(t)
  const name = 'script with spaces.fish'
  const path = join(dir, name)
  const padding = Array.from({length: 10}, (_, index) => `# separator ${index}`).join('\n')
  const initial = `function first\n    echo old\nend\n${padding}\nfunction second\n    echo baseline\nend\n`
  writeFileSync(path, initial)
  git('add', '--', name)
  git(
    '-c',
    'user.name=Example',
    '-c',
    'user.email=example@example.test',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '--quiet',
    '-m',
    'Add script',
  )

  const staged = initial.replace('    echo old', 'echo staged')
  writeFileSync(path, staged)
  git('add', '--', name)
  writeFileSync(path, staged.replace('    echo baseline', '    echo worktree'))

  const result = run()
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  const index = git('show', `:${name}`)
  assert.match(index, /    echo staged/)
  assert.match(index, /    echo baseline/)
  assert.doesNotMatch(index, /echo worktree/)
  assert.match(readFileSync(path, 'utf8'), /    echo worktree/)
})

test('fails when any staged Fish file has invalid syntax', t => {
  const {dir, git, run} = fixture(t)
  const names = ['valid script.fish', 'invalid script.fish']
  writeFileSync(join(dir, names[0]), 'echo valid\n')
  const invalid = 'function broken\n    echo invalid\n'
  writeFileSync(join(dir, names[1]), invalid)
  git('add', '--', ...names)

  const result = run()
  assert.notEqual(result.status, 0)
  assert.equal(readFileSync(join(dir, names[1]), 'utf8'), invalid)
  const staged = git('diff', '--cached', '--name-only')
  for (const name of names) assert.match(staged, new RegExp(name.replace('.', '\\.')))
})

test('pre-commit stops and returns a failing formatter or lint-staged status', t => {
  const {dir, env} = fixture(t)
  const bin = join(dir, 'bin')
  const marker = join(dir, 'lint-ran')
  mkdirSync(bin)
  writeFileSync(join(bin, 'npm'), '#!/bin/sh\nexit "$MOCK_NPM_STATUS"\n', {mode: 0o755})
  writeFileSync(join(bin, 'npx'), '#!/bin/sh\nprintf called > "$MOCK_MARKER"\nexit 23\n', {mode: 0o755})
  const hook = join(root, '.husky', 'pre-commit')
  const hookEnv = {...env, PATH: `${bin}:${env.PATH}`, MOCK_MARKER: marker}

  const lintFailure = spawnSync('sh', [hook], {cwd: dir, env: {...hookEnv, MOCK_NPM_STATUS: '0'}})
  assert.equal(lintFailure.status, 23)
  assert.equal(existsSync(marker), true)
  unlinkSync(marker)

  const formatFailure = spawnSync('sh', [hook], {cwd: dir, env: {...hookEnv, MOCK_NPM_STATUS: '19'}})
  assert.equal(formatFailure.status, 19)
  assert.equal(existsSync(marker), false)
})
