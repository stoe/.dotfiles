import assert from 'node:assert/strict'
import {execFileSync, spawnSync} from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {fileURLToPath} from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const fish = execFileSync('fish', ['--no-config', '-c', 'status fish-path'], {
  encoding: 'utf8',
}).trim()

const brewfiles = {
  Brewfile: `# Base
mas "Base ignored", id: 1001
mas "Normal app", id: 1010
cask"example/tap/hidden-cask"
cask "normal-cask"
# cleanup-ignore-app "/not installed/Base App.app" mas "Base ignored", id: 1001
`,
  'Brewfile.optional': `# Optional
# cleanup-ignore-app "/not installed/Optional App.app" mas("Optional ignored", id: 1002)
`,
  'Brewfile.personal': `# Personal
mas "Personal app", id: 1012
vscode "personal.extension"
# cleanup-ignore-app "/not installed/Personal App.app" mas "Personal ignored", id: 1003
`,
  'Brewfile.work': `# Work
mas "Work app", id: 1011
vscode "work.extension"
# cleanup-ignore-app "/not installed/Work App.app" mas "Work ignored", id: 1004
`,
  'Brewfile.work.extra': `# Extra work packages
brew "work-extra"
vscode'work-extra.extension'
# cleanup-ignore-app "/not installed/Work Extra.app" mas "Work extra ignored", id: 1008
`,
  'Brewfile.personal.extra': `# Extra personal packages
brew "personal-extra"
vscode "personal-extra.extension"
`,
  'Brewfile.vsc': `# VS Code
vscode "example.extension"
# cleanup-ignore-app "/not installed/VS Code App.app" mas "VS Code ignored", id: 1005
# cleanup-ignore-app "/not installed/Copilot.app" cask "github-copilot-app"
# cleanup-ignore-app "/not installed/Copilot CLI.app" cask "copilot-cli@prerelease"
`,
  'Brewfile.extra': `# Additional shared packages
cask "extra-active"
vscode"extra.extension"
# cleanup-ignore-app "/not installed/Extra App.app" mas "Extra ignored", id: 1006
# cleanup-ignore-app "/not installed/Hidden App.app" cask'hidden-cask'
# # cleanup-ignore-app "/not installed/Commented App.app" mas "Commented out", id: 10010
`,
  'Brewfile.local.shared': `# Another source, not the generated Brewfile.local
# cleanup-ignore-app "/not installed/Local App.app" mas "Local ignored", id: 1007
# cleanup-ignore-app "/not installed/Qualified App.app" cask "example/tap/qualified-only"
`,
}

const driver = `
function section
end
function ok
end
function disabled
end
function abort
    printf '%s\\n' "$argv" >&2
    return 1
end
function formatexec
    set -l words (string split ' ' -- "$argv[1]")
    $words
end
if test -n "$RUN_FUNCTION"
    source "$RUN_SCRIPT"; or exit 1
    if test -n "$RUN_ARGS"
        $RUN_FUNCTION "$RUN_ARGS"
    else
        $RUN_FUNCTION
    end
else if test -n "$RUN_ARGS"
    source "$RUN_SCRIPT" "$RUN_ARGS"
else
    source "$RUN_SCRIPT"
end
`

function fixture(t, host = 'work-machine') {
  const dir = mkdtempSync(join(tmpdir(), 'dotfiles-brew-test-'))
  t.after(() => rmSync(dir, {recursive: true, force: true}))

  const brewDir = join(dir, 'script', 'brew')
  const binDir = join(dir, 'bin')
  mkdirSync(brewDir, {recursive: true})
  mkdirSync(binDir)

  for (const name of ['install', 'cleanup', 'lib.fish', 'check-casks.rb']) {
    copyFileSync(join(root, 'script', 'brew', name), join(brewDir, name))
  }
  const functionsDir = join(dir, 'config', 'fish', 'functions')
  mkdirSync(functionsDir, {recursive: true})
  copyFileSync(
    join(root, 'config', 'fish', 'functions', 'machine_context.fish'),
    join(functionsDir, 'machine_context.fish'),
  )
  for (const [name, content] of Object.entries(brewfiles)) {
    writeFileSync(join(brewDir, name), content)
  }
  writeFileSync(join(brewDir, 'Brewfile.local'), '# cleanup-ignore-app "/stale.app" mas "Stale", id: 1999\n')
  writeFileSync(join(brewDir, 'Brewfile.extra.lock.json'), '{"poison": true}\n')

  function mock(name, body) {
    writeFileSync(join(binDir, name), `#!/bin/sh\n${body}\n`, {mode: 0o755})
  }

  const log = `printf '__COMMAND__ ' >> "$COMMAND_LOG"
printf '<%s> ' "$@" >> "$COMMAND_LOG"
printf '\\n' >> "$COMMAND_LOG"`

  mock(
    'brew',
    `${log.replace('__COMMAND__', 'brew')}
case "$1" in
  ruby)
    printf '%s %s\\n' "$HOMEBREW_NO_AUTO_UPDATE" "$HOMEBREW_FORCE_API_AUTO_UPDATE" >> "$TEST_ROOT/guard.update-flags"
    if [ "$MOCK_CHECK_FAIL" = "1" ]; then
      exit 1
    fi
    for token in $MOCK_BLOCKED_CASKS; do
      printf 'BLOCKED\\t%s\\n' "$token"
    done
    if [ -n "$MOCK_PENDING_CASK" ] && [ ! -f "$TEST_ROOT/tap-ready" ]; then
      printf 'PENDING\\t%s\\n' "$MOCK_PENDING_CASK"
    fi
    printf 'READY\\n'
    ;;
  list) printf 'fish 4.0\\n' ;;
  outdated)
    if [ "$2" = "--cask" ]; then
      printf '%s\\n' 'example/tap/hidden-cask 1 < 2' 'github-copilot-app 1 < 2' 'copilot-cli@prerelease 1 < 2' 'normal-cask 1 < 2'
    else
      printf '%s\\n' 'normal-formula 1 < 2'
    fi
    ;;
  bundle)
    case "$2" in
      list) exit 0 ;;
      check) label=check ;;
      cleanup) label=cleanup ;;
      *) label=install ;;
    esac
    while [ "$#" -gt 0 ]; do
      if [ "$1" = "--file" ]; then
        cp "$2" "$TEST_ROOT/$label.Brewfile"
        printf '%s\\n' "$HOMEBREW_BUNDLE_MAS_SKIP" > "$TEST_ROOT/$label.mas-skip"
        printf '%s\\n' "$HOMEBREW_BUNDLE_CASK_SKIP" > "$TEST_ROOT/$label.cask-skip"
        printf '%s %s\\n' "$HOMEBREW_NO_AUTO_UPDATE" "$HOMEBREW_FORCE_API_AUTO_UPDATE" > "$TEST_ROOT/$label.update-flags"
        printf '%s\\n' "$HOMEBREW_BUNDLE_CASK_SKIP" >> "$TEST_ROOT/$label.cask-skip-history"
        if [ "$label" = "install" ] && [ "$MOCK_TAP_RESOLVES" = "1" ]; then
          touch "$TEST_ROOT/tap-ready"
        fi
        if [ "$label" = "install" ] && [ "$MOCK_BUNDLE_FAIL" = "1" ]; then
          exit 3
        fi
        break
      fi
      shift
    done
    ;;
  upgrade)
    printf '%s %s\\n' "$HOMEBREW_NO_AUTO_UPDATE" "$HOMEBREW_FORCE_API_AUTO_UPDATE" >> "$TEST_ROOT/upgrade.update-flags"
    ;;
esac`,
  )
  mock(
    'mas',
    `${log.replace('__COMMAND__', 'mas')}
if [ "$1" = "outdated" ]; then
  printf '%s\\n' ' 1001 Base ignored' '1002 Optional ignored' '1003 Personal ignored' '1004 Work ignored' '1005 VS Code ignored' '1006 Extra ignored' ' 1007 Local ignored' '1008 Work extra ignored' ' 10010 Commented out' '1010 Normal app'
fi`,
  )
  mock('hostname', 'printf "%s\\n" "$MOCK_HOST"')
  for (const name of ['gh', 'copilot', 'code', 'code-insiders']) {
    mock(name, log.replace('__COMMAND__', name))
  }

  return {
    dir,
    brewDir,
    env: {
      ...process.env,
      PATH: `${binDir}:/usr/bin:/bin:/usr/sbin:/sbin`,
      HOME: dir,
      TMPDIR: dir,
      DFH: dir,
      TEST_ROOT: dir,
      COMMAND_LOG: join(dir, 'commands'),
      MOCK_HOST: host,
      WORK_MACHINE_NAME: 'work-machine',
      PERSONAL_MACHINE_NAME: 'personal-machine',
      HOMEBREW_BUNDLE_MAS_SKIP: '777777',
      HOMEBREW_BUNDLE_CASK_SKIP: 'existing-skip',
      HOMEBREW_NO_AUTO_UPDATE: '',
      HOMEBREW_FORCE_API_AUTO_UPDATE: '1',
    },
  }
}

function run(fix, script, args = '', func = '') {
  return spawnSync(fish, ['--no-config', '-c', driver], {
    encoding: 'utf8',
    env: {
      ...fix.env,
      RUN_SCRIPT: script,
      RUN_ARGS: args,
      RUN_FUNCTION: func,
    },
  })
}

function assertSuccess(result) {
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
}

function listedEntries(path) {
  return execFileSync('brew', ['bundle', 'list', '--all', `--file=${path}`], {
    encoding: 'utf8',
    env: {...process.env, HOMEBREW_NO_AUTO_UPDATE: '1', HOMEBREW_NO_ANALYTICS: '1'},
  }).split('\n')
}

test('test runner hides successful output and reports failures', () => {
  const testDriver = `
function section
    printf '[ %s ] %s\\n' "$argv[1]" "$argv[2]"
end
function ok; end
function abort
    printf '%s\\n' "$argv" >&2
end
function npx; end
function find; end
function fish; end
function fish_indent; end
function brew; end
function shellcheck; end
function node
    printf 'NODE_STDOUT\\n'
    printf 'NODE_STDERR\\n' >&2
    test "$MOCK_NODE_FAIL" != 1
end
source "$argv[1]"
`
  for (const [fail, expectedStatus] of [
    ['0', 0],
    ['1', 1],
  ]) {
    const result = spawnSync(fish, ['--no-config', '-c', testDriver, join(root, 'script', 'test')], {
      encoding: 'utf8',
      env: {...process.env, MOCK_NODE_FAIL: fail},
    })
    assert.equal(result.status, expectedStatus, `${result.stdout}\n${result.stderr}`)
    assert.match(result.stdout, /\[ SHELL \] helper behavior/)
    if (fail === '0') {
      assert.doesNotMatch(result.stdout + result.stderr, /NODE_STDOUT|NODE_STDERR/)
    } else {
      assert.match(result.stderr, /NODE_STDOUT/)
      assert.match(result.stderr, /NODE_STDERR/)
    }
  }
})

test('install retains every Brewfile and skips ignored apps in both modes', t => {
  const fix = fixture(t)

  for (const [args, label] of [
    ['-n', 'check'],
    ['', 'install'],
  ]) {
    assertSuccess(run(fix, join(fix.brewDir, 'install'), args))
    const snapshot = join(fix.dir, `${label}.Brewfile`)
    const manifest = readFileSync(snapshot, 'utf8')
    for (const [name, content] of Object.entries(brewfiles)) {
      assert.ok(manifest.includes(`# Source: ${name}`))
      for (const line of content.trimEnd().split('\n')) {
        assert.ok(manifest.includes(line), `missing line from ${name}: ${line}`)
      }
    }
    assert.ok(!manifest.includes('poison'))
    assert.ok(!manifest.includes('Stale'))

    const entries = listedEntries(snapshot)
    assert.ok(entries.includes('Work app'))
    assert.ok(entries.includes('extra-active'))
    assert.ok(entries.includes('work-extra'))
    assert.ok(!entries.includes('personal-extra'))
    assert.ok(!entries.includes('Personal app'))
    assert.ok(!entries.includes('example.extension'))
    assert.ok(!entries.includes('extra.extension'))
    assert.ok(!entries.includes('work.extension'))

    const masSkip = readFileSync(join(fix.dir, `${label}.mas-skip`), 'utf8')
      .trim()
      .split(/\s+/)
    for (const id of ['777777', '1001', '1002', '1003', '1004', '1005', '1006', '1007', '1008']) {
      assert.ok(masSkip.includes(id), `missing MAS skip ${id}`)
    }
    assert.ok(!masSkip.includes('1999'))
    assert.ok(!masSkip.includes('10010'))

    const caskSkip = readFileSync(join(fix.dir, `${label}.cask-skip`), 'utf8')
      .trim()
      .split(/\s+/)
    for (const token of [
      'existing-skip',
      'hidden-cask',
      'example/tap/hidden-cask',
      'github-copilot-app',
      'copilot-cli@prerelease',
      'example/tap/qualified-only',
      'qualified-only',
    ]) {
      assert.ok(caskSkip.includes(token), `missing cask skip ${token}`)
    }

    if (label === 'check') {
      const result = spawnSync('brew', ['bundle', 'check', '--verbose', '--file=-'], {
        encoding: 'utf8',
        input: 'mas "Base ignored", id: 1001\ncask "example/tap/hidden-cask"\n',
        env: {
          ...process.env,
          HOMEBREW_NO_AUTO_UPDATE: '1',
          HOMEBREW_NO_ANALYTICS: '1',
          HOMEBREW_BUNDLE_MAS_SKIP: masSkip.join(' '),
          HOMEBREW_BUNDLE_CASK_SKIP: caskSkip.join(' '),
        },
      })
      assertSuccess(result)
    }
  }
  const log = readFileSync(fix.env.COMMAND_LOG, 'utf8')
  assert.match(log, /^code <--install-extension> <extra.extension> <--force>/m)
  assert.match(log, /^code-insiders <--install-extension> <work.extension> <--force>/m)
  assert.match(log, /^code-insiders <--install-extension> <work-extra.extension> <--force>/m)
  assert.doesNotMatch(log, /^code(?:-insiders)? <--install-extension> <personal(?:-extra)?\.extension>/m)
})

test('cleanup keeps ignored apps from every file, including absent paths', t => {
  const fix = fixture(t, 'personal-machine')

  for (const args of ['-n', '']) {
    assertSuccess(run(fix, join(fix.brewDir, 'cleanup'), args))
    const snapshot = join(fix.dir, 'cleanup.Brewfile')
    const manifest = readFileSync(snapshot, 'utf8')
    for (const content of Object.values(brewfiles)) {
      assert.ok(manifest.includes(content.trimEnd()))
    }
    const entries = listedEntries(snapshot)
    assert.ok(entries.includes('Personal app'))
    assert.ok(!entries.includes('Work app'))
    assert.ok(entries.includes('personal-extra'))
    assert.ok(!entries.includes('work-extra'))
    assert.ok(entries.includes('example.extension'))
    assert.match(manifest, /^cask "example\/tap\/qualified-only"$/m)
    for (const name of [
      'Base ignored',
      'Optional ignored',
      'Personal ignored',
      'Work ignored',
      'Work extra ignored',
      'VS Code ignored',
      'Extra ignored',
      'Local ignored',
      'hidden-cask',
      'github-copilot-app',
      'copilot-cli@prerelease',
      'qualified-only',
    ]) {
      assert.ok(entries.includes(name), `cleanup would not keep ${name}`)
    }
  }
})

test('install does not sync extensions through an ignored editor', t => {
  const fix = fixture(t)
  writeFileSync(
    join(fix.brewDir, 'Brewfile.extra'),
    `${brewfiles['Brewfile.extra']}# cleanup-ignore-app "/not installed/Code.app" cask "visual-studio-code"\n`,
  )

  for (const [args, label] of [
    ['-n', 'check'],
    ['', 'install'],
  ]) {
    assertSuccess(run(fix, join(fix.brewDir, 'install'), args))
    const snapshot = join(fix.dir, `${label}.Brewfile`)
    assert.ok(readFileSync(snapshot, 'utf8').includes('vscode"extra.extension"'))
    const entries = listedEntries(snapshot)
    assert.ok(!entries.includes('extra.extension'))
    assert.ok(entries.includes('extra-active'))
  }
  const log = readFileSync(fix.env.COMMAND_LOG, 'utf8')
  assert.doesNotMatch(log, /^code </m)
  assert.match(log, /^code-insiders <--list-extensions>/m)
  assert.match(log, /^code-insiders <--install-extension> <example.extension> <--force>/m)
  assert.match(log, /^code-insiders <--install-extension> <extra.extension> <--force>/m)
})

test('install does not sync through ignored VS Code Insiders', t => {
  const fix = fixture(t)
  writeFileSync(
    join(fix.brewDir, 'Brewfile.extra'),
    `${brewfiles['Brewfile.extra']}# cleanup-ignore-app "/not installed/Insiders.app" cask "visual-studio-code@insiders"\n`,
  )

  assertSuccess(run(fix, join(fix.brewDir, 'install')))
  const entries = listedEntries(join(fix.dir, 'install.Brewfile'))
  assert.ok(!entries.includes('extra.extension'))
  const log = readFileSync(fix.env.COMMAND_LOG, 'utf8')
  assert.doesNotMatch(log, /^code-insiders </m)
  assert.match(log, /^code <--install-extension> <extra.extension> <--force>/m)
})

test('cleanup skips extension removal when an editor is ignored', t => {
  const fix = fixture(t)
  writeFileSync(
    join(fix.brewDir, 'Brewfile.extra'),
    `${brewfiles['Brewfile.extra']}# cleanup-ignore-app "/not installed/Insiders.app" cask "visual-studio-code@insiders"\n`,
  )

  for (const args of ['-n', '']) {
    assertSuccess(run(fix, join(fix.brewDir, 'cleanup'), args))
  }
  const cleanup = readFileSync(fix.env.COMMAND_LOG, 'utf8')
    .split('\n')
    .filter(line => line.startsWith('brew <bundle> <cleanup>'))
  assert.equal(cleanup.length, 2)
  assert.ok(cleanup.every(line => line.includes('<--no-vscode>')))
})

test('bootstrap base bundle honors ignores from all Brewfiles', t => {
  const fix = fixture(t)
  const base = `${brewfiles.Brewfile}vscode"bootstrap.extension"\n`
  writeFileSync(join(fix.brewDir, 'Brewfile'), base)
  const lib = join(fix.brewDir, 'lib.fish')

  assertSuccess(run(fix, lib, fix.brewDir, '_brew_install_base_bundle'))
  const snapshot = join(fix.dir, 'install.Brewfile')
  const entries = listedEntries(snapshot)
  assert.ok(entries.includes('bootstrap.extension'))
  assert.ok(!entries.includes('extra-active'))
  const masSkip = readFileSync(join(fix.dir, 'install.mas-skip'), 'utf8').trim().split(/\s+/)
  assert.ok(masSkip.includes('1003'))
  assert.ok(masSkip.includes('1007'))
  const caskSkip = readFileSync(join(fix.dir, 'install.cask-skip'), 'utf8').trim().split(/\s+/)
  assert.ok(caskSkip.includes('example/tap/hidden-cask'))

  writeFileSync(
    join(fix.brewDir, 'Brewfile.extra'),
    `${brewfiles['Brewfile.extra']}# cleanup-ignore-app "/not installed/Code.app" cask "visual-studio-code"\n`,
  )
  assertSuccess(run(fix, lib, fix.brewDir, '_brew_install_base_bundle'))
  assert.ok(!listedEntries(snapshot).includes('bootstrap.extension'))
  assert.ok(readFileSync(snapshot, 'utf8').includes('vscode"bootstrap.extension"'))
  assert.ok(!readdirSync(fix.dir).some(name => name.startsWith('dotfiles-brew.')))
})

test('brewup skips ignored casks and MAS IDs without skipping other updates', t => {
  const fix = fixture(t)
  const script = join(root, 'config', 'fish', 'functions', 'brewup.fish')
  assertSuccess(run(fix, script, '-y', 'brewup'))

  const log = readFileSync(fix.env.COMMAND_LOG, 'utf8')
  const upgrades = log.split('\n').filter(line => /^(brew|mas) <upgrade>/.test(line))
  assert.deepEqual(upgrades, [
    'brew <upgrade> <--cask> <--greedy-latest> <normal-cask> ',
    'mas <upgrade> <10010> <1010> ',
    'brew <upgrade> <--formula> <normal-formula> ',
  ])
  assert.deepEqual(readFileSync(join(fix.dir, 'upgrade.update-flags'), 'utf8').trim().split('\n'), ['1 0', '1 0'])
})

test('brewup does not invoke app upgrades when every app is ignored', t => {
  const fix = fixture(t)
  writeFileSync(
    join(fix.brewDir, 'Brewfile.extra'),
    `${brewfiles['Brewfile.extra']}# cleanup-ignore-app "/not installed/Normal.app" cask "normal-cask"
# cleanup-ignore-app "/not installed/Commented.app" mas "Commented out", id: 10010
# cleanup-ignore-app "/not installed/Normal MAS.app" mas "Normal app", id: 1010
`,
  )

  assertSuccess(run(fix, join(root, 'config', 'fish', 'functions', 'brewup.fish'), '-y', 'brewup'))
  const log = readFileSync(fix.env.COMMAND_LOG, 'utf8')
  assert.doesNotMatch(log, /^brew <upgrade> <--cask>/m)
  assert.doesNotMatch(log, /^mas <upgrade>/m)
  assert.match(log, /^brew <upgrade> <--formula> <normal-formula>/m)
})

test('ghup respects ignored Copilot casks and still updates other tools', t => {
  const fix = fixture(t)
  const script = join(root, 'config', 'fish', 'functions', 'ghup.fish')
  assertSuccess(run(fix, script, '', 'ghup'))
  const log = readFileSync(fix.env.COMMAND_LOG, 'utf8')
  assert.ok(log.includes('gh <extension> <upgrade> <--all> '))
  assert.ok(!log.includes('copilot <update>'))
  assert.ok(!log.includes('brew <upgrade>'))

  writeFileSync(join(fix.brewDir, 'Brewfile.vsc'), 'vscode "example.extension"\n')
  assertSuccess(run(fix, script, '', 'ghup'))
  const updatedLog = readFileSync(fix.env.COMMAND_LOG, 'utf8')
  assert.ok(updatedLog.includes('copilot <update> '))
  assert.ok(updatedLog.includes('brew <upgrade> <--greedy> <--cask> <github-copilot-app> <--yes> '))
  assert.equal(readFileSync(join(fix.dir, 'upgrade.update-flags'), 'utf8').trim(), '1 0')
})

test('malformed ignore markers fail before updating or cleaning apps', t => {
  const fix = fixture(t)
  writeFileSync(join(fix.brewDir, 'Brewfile.extra'), '# cleanup-ignore-app "/not installed/Bad.app" mas "Missing ID"\n')
  for (const [script, args, func] of [
    [join(fix.brewDir, 'install'), '', ''],
    [join(fix.brewDir, 'cleanup'), '', ''],
    [join(root, 'config', 'fish', 'functions', 'brewup.fish'), '-y', 'brewup'],
    [join(root, 'config', 'fish', 'functions', 'ghup.fish'), '', 'ghup'],
    [join(fix.brewDir, 'lib.fish'), fix.brewDir, '_brew_install_base_bundle'],
  ]) {
    const result = run(fix, script, args, func)
    assert.notEqual(result.status, 0, `${script} accepted a malformed ignore marker`)
  }
  assert.ok(!existsSync(fix.env.COMMAND_LOG), 'a command ran despite an invalid ignore marker')
})

test('install, bootstrap, and updates skip casks blocked by ignored dependencies', t => {
  const fix = fixture(t)
  fix.env.MOCK_BLOCKED_CASKS = 'normal-cask github-copilot-app'

  for (const args of ['-n', '']) {
    assertSuccess(run(fix, join(fix.brewDir, 'install'), args))
  }
  for (const label of ['check', 'install']) {
    const skipped = readFileSync(join(fix.dir, `${label}.cask-skip`), 'utf8')
      .trim()
      .split(/\s+/)
    assert.ok(skipped.includes('normal-cask'))
    assert.ok(!skipped.includes('extra-active'))
    assert.equal(readFileSync(join(fix.dir, `${label}.update-flags`), 'utf8').trim(), '1 0')
  }

  assertSuccess(run(fix, join(fix.brewDir, 'lib.fish'), fix.brewDir, '_brew_install_base_bundle'))
  assert.ok(readFileSync(join(fix.dir, 'install.cask-skip'), 'utf8').split(/\s+/).includes('normal-cask'))

  assertSuccess(run(fix, join(root, 'config', 'fish', 'functions', 'brewup.fish'), '-y', 'brewup'))
  writeFileSync(join(fix.brewDir, 'Brewfile.vsc'), 'vscode "example.extension"\n')
  assertSuccess(run(fix, join(root, 'config', 'fish', 'functions', 'ghup.fish'), '', 'ghup'))
  const log = readFileSync(fix.env.COMMAND_LOG, 'utf8')
  assert.doesNotMatch(log, /^brew <upgrade> <--cask>/m)
  assert.doesNotMatch(log, /^brew <upgrade> <--greedy> <--cask> <github-copilot-app>/m)
  assert.match(log, /^brew <upgrade> <--formula> <normal-formula>/m)
  assert.match(log, /^mas <upgrade> <10010> <1010>/m)
  assert.equal(readFileSync(join(fix.dir, 'upgrade.update-flags'), 'utf8').trim(), '1 0')
  assert.ok(
    readFileSync(join(fix.dir, 'guard.update-flags'), 'utf8')
      .trim()
      .split('\n')
      .every(value => value === '1 0'),
  )
})

test('MAS-only ignores leave Homebrew auto-update settings unchanged', t => {
  const fix = fixture(t)
  for (const [name, content] of Object.entries(brewfiles)) {
    writeFileSync(join(fix.brewDir, name), content.replace(/^# cleanup-ignore-app .* cask.*\n/gm, ''))
  }
  assertSuccess(run(fix, join(root, 'config', 'fish', 'functions', 'brewup.fish'), '-y', 'brewup'))
  assert.ok(!existsSync(join(fix.dir, 'guard.update-flags')))
  assert.ok(
    readFileSync(join(fix.dir, 'upgrade.update-flags'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .every(value => value === ' 1'),
  )
})

test('updaters restore the caller Homebrew update settings', t => {
  const fix = fixture(t)
  writeFileSync(join(fix.brewDir, 'Brewfile.vsc'), 'vscode "example.extension"\n')
  for (const [name, args] of [
    ['brewup', '-y'],
    ['ghup', ''],
  ]) {
    const result = spawnSync(
      fish,
      [
        '--no-config',
        '-c',
        `${driver}\nprintf 'CALLER FLAGS: <%s> <%s>\\n' "$HOMEBREW_NO_AUTO_UPDATE" "$HOMEBREW_FORCE_API_AUTO_UPDATE"`,
      ],
      {
        encoding: 'utf8',
        env: {
          ...fix.env,
          RUN_SCRIPT: join(root, 'config', 'fish', 'functions', `${name}.fish`),
          RUN_FUNCTION: name,
          RUN_ARGS: args,
        },
      },
    )
    assertSuccess(result)
    assert.match(result.stdout, /CALLER FLAGS: <> <1>/)
  }
})

test('bundle retries casks once newly installed taps make dependency checks possible', t => {
  for (const operation of ['install', 'bootstrap']) {
    const fix = fixture(t)
    fix.env.MOCK_PENDING_CASK = 'normal-cask'
    fix.env.MOCK_TAP_RESOLVES = '1'
    const result =
      operation === 'install'
        ? run(fix, join(fix.brewDir, 'install'))
        : run(fix, join(fix.brewDir, 'lib.fish'), fix.brewDir, '_brew_install_base_bundle')
    assertSuccess(result)

    const history = readFileSync(join(fix.dir, 'install.cask-skip-history'), 'utf8').trim().split('\n')
    assert.equal(history.length, 2)
    assert.ok(history[0].split(/\s+/).includes('normal-cask'))
    assert.ok(!history[1].split(/\s+/).includes('normal-cask'))
  }
})

test('a failed dependency check prevents cask installation or upgrades', t => {
  const fix = fixture(t)
  fix.env.MOCK_CHECK_FAIL = '1'
  for (const [script, args, func] of [
    [join(fix.brewDir, 'install'), '', ''],
    [join(fix.brewDir, 'lib.fish'), fix.brewDir, '_brew_install_base_bundle'],
    [join(root, 'config', 'fish', 'functions', 'brewup.fish'), '-y', 'brewup'],
  ]) {
    assert.notEqual(run(fix, script, args, func).status, 0)
  }
  writeFileSync(join(fix.brewDir, 'Brewfile.vsc'), 'vscode "example.extension"\n')
  assert.notEqual(run(fix, join(root, 'config', 'fish', 'functions', 'ghup.fish'), '', 'ghup').status, 0)
  const log = readFileSync(fix.env.COMMAND_LOG, 'utf8')
  assert.doesNotMatch(log, /^brew <bundle> <--file>/m)
  assert.doesNotMatch(log, /^brew <upgrade> <--cask>/m)
  assert.doesNotMatch(log, /^brew <upgrade> <--greedy> <--cask>/m)
})

test('unresolved cask checks after tapping report failure', t => {
  for (const operation of ['install', 'bootstrap']) {
    const fix = fixture(t)
    fix.env.MOCK_PENDING_CASK = 'normal-cask'
    const result =
      operation === 'install'
        ? run(fix, join(fix.brewDir, 'install'))
        : run(fix, join(fix.brewDir, 'lib.fish'), fix.brewDir, '_brew_install_base_bundle')
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /Unable to inspect casks after tapping: normal-cask/)
  }
})

test('bundle failures are reported without syncing extensions', t => {
  for (const operation of ['install', 'bootstrap']) {
    const fix = fixture(t)
    fix.env.MOCK_BUNDLE_FAIL = '1'
    const result =
      operation === 'install'
        ? run(fix, join(fix.brewDir, 'install'))
        : run(fix, join(fix.brewDir, 'lib.fish'), fix.brewDir, '_brew_install_base_bundle')
    assert.notEqual(result.status, 0)
    assert.doesNotMatch(readFileSync(fix.env.COMMAND_LOG, 'utf8'), /^code(?:-insiders)? <--install-extension>/m)
  }
})

test('Homebrew dependency graphs block missing ignored casks but allow installed dependencies', () => {
  const code = `
require "cask/cask_loader"
require "formula"
require "unpack_strategy"
checker = ARGV.shift
def make_cask(token, dependency = nil, installed = false, formula = nil)
  cask = Cask::Cask.new(token) do
    version "1.0"
    url "https://example.invalid/#{token}.zip"
    depends_on cask: dependency if dependency
    depends_on formula: formula if formula
  end
  cask.define_singleton_method(:installed?) { installed }
  cask
end
formula = Formula.allocate
formula.define_singleton_method(:name) { "bridge-formula" }
formula.define_singleton_method(:deps) { [] }
formula.define_singleton_method(:requirements) { [Struct.new(:cask).new("missing")] }
Formula.define_singleton_method(:[]) { |name| name == "bridge-formula" ? formula : raise(name) }
items = {
  "blocked" => make_cask("blocked", "middle"),
  "via-formula" => make_cask("via-formula", nil, false, "bridge-formula"),
  "middle" => make_cask("middle", "missing"),
  "missing" => make_cask("missing"),
  "installed-protected" => make_cask("installed-protected", nil, true),
  "safe-installed" => make_cask("safe-installed", "installed-protected"),
  "safe" => make_cask("safe")
}
Cask::CaskLoader.define_singleton_method(:load) { |name, **| items.fetch(name.split("/").last) }
UnpackStrategy.singleton_class.send(:define_method, :strategies) { [] }
ARGV.replace(%w[2 example/tap/missing installed-protected --casks blocked via-formula installed-protected safe-installed safe])
load checker
`
  const result = spawnSync('brew', ['ruby', '-e', code, '--', join(root, 'script', 'brew', 'check-casks.rb')], {
    encoding: 'utf8',
    env: {
      ...process.env,
      HOMEBREW_DEVELOPER: '1',
      HOMEBREW_NO_AUTO_UPDATE: '1',
      HOMEBREW_NO_ANALYTICS: '1',
    },
  })
  assertSuccess(result)
  assert.deepEqual(result.stdout.trim().split('\n'), [
    'BLOCKED\tblocked',
    'BLOCKED\tvia-formula',
    'BLOCKED\tinstalled-protected',
    'READY',
  ])
})

test('a cask metadata error fails the dependency check', () => {
  const code = `
require "cask/cask_loader"
require "unpack_strategy"
checker = ARGV.shift
ignored = Cask::Cask.new("ignored") do
  version "1.0"
  url "https://example.invalid/ignored.zip"
end
ignored.define_singleton_method(:installed?) { false }
Cask::CaskLoader.define_singleton_method(:load) do |name, **|
  name == "ignored" ? ignored : raise("metadata unavailable")
end
UnpackStrategy.singleton_class.send(:define_method, :strategies) { [] }
ARGV.replace(%w[1 ignored --casks unavailable])
load checker
`
  const result = spawnSync('brew', ['ruby', '-e', code, '--', join(root, 'script', 'brew', 'check-casks.rb')], {
    encoding: 'utf8',
    env: {
      ...process.env,
      HOMEBREW_DEVELOPER: '1',
      HOMEBREW_NO_AUTO_UPDATE: '1',
      HOMEBREW_NO_ANALYTICS: '1',
    },
  })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /Cannot inspect unavailable's dependencies: metadata unavailable/)
  assert.doesNotMatch(result.stdout, /READY/)
})

test('unknown or Air archives are skipped when Adobe AIR is ignored and missing', () => {
  const code = `
require "cask/cask_loader"
require "unpack_strategy"
checker, air_installed = ARGV.shift(2)
def make_cask(token, type = nil, installed = false)
  cask = Cask::Cask.new(token) do
    version "1.0"
    url "https://example.invalid/#{token}.zip"
    container type: type if type
  end
  cask.define_singleton_method(:installed?) { installed }
  cask
end
items = {
  "adobe-air" => make_cask("adobe-air", nil, air_installed == "1"),
  "unknown" => make_cask("unknown"),
  "air" => make_cask("air", :air),
  "naked" => make_cask("naked", :naked)
}
Cask::CaskLoader.define_singleton_method(:load) { |name, **| items.fetch(name) }
UnpackStrategy.singleton_class.send(:define_method, :strategies) { [UnpackStrategy::Air] }
ARGV.replace(%w[1 adobe-air --casks unknown air naked])
load checker
`
  for (const [installed, expected] of [
    ['0', ['BLOCKED\tunknown', 'BLOCKED\tair', 'READY']],
    ['1', ['READY']],
  ]) {
    const result = spawnSync(
      'brew',
      ['ruby', '-e', code, '--', join(root, 'script', 'brew', 'check-casks.rb'), installed],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          HOMEBREW_DEVELOPER: '1',
          HOMEBREW_NO_AUTO_UPDATE: '1',
          HOMEBREW_NO_ANALYTICS: '1',
        },
      },
    )
    assertSuccess(result)
    assert.deepEqual(result.stdout.trim().split('\n'), expected)
  }
})

test('unavailable archive handlers defer casks while a Brewfile tap is pending', t => {
  const fix = fixture(t)
  const brewfile = join(fix.brewDir, 'Brewfile')
  const code = `
require "cask/cask_loader"
require "unpack_strategy"
checker, brewfile = ARGV.shift(2)
items = %w[ignored candidate].to_h do |name|
  cask = Cask::Cask.new(name) do
    version "1.0"
    url "https://example.invalid/#{name}.zip"
  end
  cask.define_singleton_method(:installed?) { false }
  [name, cask]
end
class MissingStrategy
  def initialize(_path); end
  def dependencies
    raise FormulaUnavailableError, "missing-handler"
  end
end
Cask::CaskLoader.define_singleton_method(:load) { |name, **| items.fetch(name) }
UnpackStrategy.singleton_class.send(:define_method, :strategies) { [MissingStrategy] }
ARGV.replace(["1", "ignored", "--brewfile", brewfile])
load checker
`
  for (const [tap, expected] of [
    ['tap "dotfiles-test-missing/handler"\n', ['PENDING\tcandidate', 'READY']],
    ['', ['READY']],
  ]) {
    writeFileSync(brewfile, `${tap}cask "candidate"\n`)
    const result = spawnSync(
      'brew',
      ['ruby', '-e', code, '--', join(root, 'script', 'brew', 'check-casks.rb'), brewfile],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          HOMEBREW_DEVELOPER: '1',
          HOMEBREW_NO_AUTO_UPDATE: '1',
          HOMEBREW_NO_ANALYTICS: '1',
        },
      },
    )
    assertSuccess(result)
    assert.deepEqual(result.stdout.trim().split('\n'), expected)
  }
})
