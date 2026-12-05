import assert from 'node:assert/strict'
import {execFileSync, spawnSync} from 'node:child_process'
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {fileURLToPath} from 'node:url'

const script = fileURLToPath(new URL('../script/lintLocal.js', import.meta.url))
const localSuffix = '.local'
const fishSuffix = `${localSuffix}.fish`

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dotfiles-local-test-'))
  const root = join(dir, 'worktree')
  const targets = join(dir, 'targets')
  mkdirSync(root)
  mkdirSync(targets)
  t.after(() => rmSync(dir, {recursive: true, force: true}))

  const env = {...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1'}
  delete env.GIT_DIR
  delete env.GIT_WORK_TREE
  delete env.GIT_INDEX_FILE
  execFileSync('git', ['init', '--quiet', root], {env})
  writeFileSync(join(root, '.gitignore'), '*.local\n*.local.fish\n')

  return {
    root,
    targets,
    run: (mode, extra = {}) =>
      spawnSync(process.execPath, [script, mode], {cwd: root, env: {...env, ...extra}, encoding: 'utf8'}),
  }
}

function parsedGit(input) {
  return execFileSync('git', ['config', '--file', '-', '--no-includes', '--null', '--list'], {input})
}

test('formats ignored overrides without exposing their names or changing links and Git settings', t => {
  const {root, targets, run} = fixture(t)
  const gitTarget = join(targets, 'git target')
  const fishTarget = join(targets, 'fish target')
  const hardlink = join(targets, 'hardlink')
  const gitLink = join(root, `first fixture${localSuffix}`)
  const gitAlias = join(root, `second fixture${localSuffix}`)
  const fishLink = join(root, `fish fixture${fishSuffix}`)
  const gitSource = [
    '[identity "fixture"]',
    '\tvalue=alpha   ',
    '\tvalue = "private # value"',
    '\tempty=',
    '\tflag',
    '\tcontinued = "first\\',
    '  second # third"',
    '[include]',
    '\tpath = missing',
    '# keep this comment',
    '',
  ].join('\n')
  writeFileSync(gitTarget, gitSource, {mode: 0o640})
  writeFileSync(fishTarget, 'if true\necho example\nend\n')
  linkSync(gitTarget, hardlink)
  symlinkSync(gitTarget, gitLink)
  symlinkSync(gitTarget, gitAlias)
  symlinkSync(fishTarget, fishLink)

  const before = parsedGit(gitSource)
  const check = run('--check')
  assert.notEqual(check.status, 0)
  assert.doesNotMatch(check.stderr, /first fixture|second fixture|fish fixture|private # value/)
  assert.equal(readFileSync(gitTarget, 'utf8'), gitSource)

  const format = run('--write')
  assert.equal(format.status, 0, format.stderr)
  assert.equal(format.stdout, '')
  assert.equal(format.stderr, '')
  for (const link of [gitLink, gitAlias, fishLink]) assert.equal(lstatSync(link).isSymbolicLink(), true)
  assert.equal(statSync(gitTarget).ino, statSync(hardlink).ino)
  assert.equal(statSync(gitTarget).mode & 0o777, 0o640)
  assert.deepEqual(parsedGit(readFileSync(gitTarget)), before)
  assert.doesNotMatch(readFileSync(gitTarget, 'utf8'), /[ \t]+$/m)
  assert.equal(readFileSync(fishTarget, 'utf8'), 'if true\n    echo example\nend\n')
  assert.equal(run('--check').status, 0)
})

test('fails without writing any override when one Git configuration is invalid', t => {
  const {root, targets, run} = fixture(t)
  const validTarget = join(targets, 'valid')
  const invalidTarget = join(targets, 'invalid')
  const nested = join(root, 'nested')
  mkdirSync(nested)
  const valid = '[section]\n\tvalue=ok\n'
  const invalid = '[broken\n  value = private-value\n'
  writeFileSync(validTarget, valid)
  writeFileSync(invalidTarget, invalid)
  symlinkSync(validTarget, join(root, `valid fixture${localSuffix}`))
  symlinkSync(invalidTarget, join(nested, `invalid fixture${localSuffix}`))

  const result = run('--write')
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /Git configuration is invalid/)
  assert.doesNotMatch(result.stderr, /invalid fixture|private-value/)
  assert.equal(readFileSync(validTarget, 'utf8'), valid)
  assert.equal(readFileSync(invalidTarget, 'utf8'), invalid)
})

test('rejects invalid Fish syntax and dangling symlinks without exposing paths', t => {
  const {root, targets, run} = fixture(t)
  const target = join(targets, 'invalid fish')
  const link = join(root, `fish fixture${fishSuffix}`)
  writeFileSync(target, 'function broken\n    echo private-value\n')
  symlinkSync(target, link)

  const invalid = run('--write')
  assert.notEqual(invalid.status, 0)
  assert.match(invalid.stderr, /Fish configuration is invalid/)
  assert.doesNotMatch(invalid.stderr, /fish fixture|private-value/)
  assert.equal(readFileSync(target, 'utf8'), 'function broken\n    echo private-value\n')

  writeFileSync(target, 'echo valid\n')
  const dangling = join(root, `missing fixture${localSuffix}`)
  symlinkSync(join(targets, 'absent'), dangling)
  assert.equal(existsSync(dangling), false)
  const missing = run('--write')
  assert.notEqual(missing.status, 0)
  assert.doesNotMatch(missing.stderr, /missing fixture|absent/)
})

test('validates and formats an ignored Brewfile using the same suffix discovery', t => {
  const {root, run} = fixture(t)
  const path = join(root, `Brewfile.fixture${localSuffix}`)
  const comments = '# cleanup-ignore-app "/sample" cask "hidden"\n# cask "hidden"\n'
  writeFileSync(path, `${comments}brew( "git" )\n`)

  assert.notEqual(run('--check').status, 0)
  const result = run('--write')
  assert.equal(result.status, 0, result.stderr)
  assert.equal(readFileSync(path, 'utf8'), `${comments}brew("git")\n`)
  assert.equal(run('--check').status, 0)
})

test('refuses Brewfile formatting that changes ignore annotations', t => {
  const {root, run} = fixture(t)
  const path = join(root, `Brewfile.fixture${localSuffix}`)
  const original = '# cleanup-ignore-app "/sample" cask "hidden"\nbrew "git"\n'
  const bin = join(root, 'bin')
  mkdirSync(bin)
  writeFileSync(path, original)
  writeFileSync(join(bin, 'rubocop'), '#!/bin/sh\nprintf \'# changed annotation\\nbrew "git"\\n\'\n', {mode: 0o755})

  const result = run('--write', {PATH: `${bin}:${process.env.PATH}`})
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /would change comments/)
  assert.equal(readFileSync(path, 'utf8'), original)
})
