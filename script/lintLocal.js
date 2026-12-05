import {spawnSync} from 'node:child_process'
import {readFileSync, realpathSync, statSync, writeFileSync} from 'node:fs'
import {basename} from 'node:path'
import {fileURLToPath} from 'node:url'

const LOCAL_SUFFIX = '.local'
const FISH_SUFFIX = `${LOCAL_SUFFIX}.fish`
const RUBOCOP_CONFIG = fileURLToPath(new URL('../config/rubocop/config.yml', import.meta.url))
const PATHSPECS = [
  ':(glob)**/*.local',
  ':(glob)**/*.local.fish',
  ':(exclude,glob)**/node_modules/**',
  ':(exclude,glob)**/.vscode/extensions/**',
]
const BREW_ENV = {
  HOMEBREW_NO_AUTO_UPDATE: '1',
  HOMEBREW_FORCE_API_AUTO_UPDATE: '0',
  HOMEBREW_NO_ANALYTICS: '1',
}

class LocalError extends Error {}

function run(command, args, input, message, environment = {}) {
  const result = spawnSync(command, args, {
    input,
    env: {...process.env, ...environment},
    maxBuffer: 8 * 1024 * 1024,
  })
  if (result.error || result.status !== 0) throw new LocalError(message)
  return result.stdout
}

function localFiles() {
  const message = 'Unable to discover local overrides.'
  const lists = [
    run('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...PATHSPECS], null, message),
    run('git', ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--', ...PATHSPECS], null, message),
  ]
  const paths = new Set(lists.flatMap(list => list.toString('utf8').split('\0').filter(Boolean)))
  const targets = new Map()

  for (const path of paths) {
    const target = realpathSync(path)
    const stat = statSync(target)
    if (!stat.isFile()) throw new LocalError('A local override target is not a regular file.')

    const stem = basename(path).slice(0, -LOCAL_SUFFIX.length)
    const type = path.endsWith(FISH_SUFFIX) ? 'fish' : /^Brewfile(?:\.|$)/.test(stem) ? 'brew' : 'git'
    const key = `${stat.dev}:${stat.ino}`
    if (targets.has(key) && targets.get(key).type !== type) {
      throw new LocalError('A local override has conflicting file types.')
    }
    targets.set(key, {target, type})
  }
  return [...targets.values()]
}

function continuationState(line, quoted) {
  let escaped = false
  for (const char of line) {
    if (escaped) {
      escaped = false
    } else if (char === '\\') {
      escaped = true
    } else if (char === '"') {
      quoted = !quoted
    } else if (!quoted && (char === '#' || char === ';')) {
      return {continued: false, quoted: false}
    }
  }
  return {continued: escaped, quoted: escaped && quoted}
}

function formatGit(original) {
  const parse = input =>
    run(
      'git',
      ['config', '--file', '-', '--no-includes', '--null', '--list'],
      input,
      'A local Git configuration is invalid.',
    )
  const before = parse(original)
  const text = original.toString('utf8')
  if (!Buffer.from(text).equals(original)) throw new LocalError('A local Git configuration is not UTF-8.')

  let continued = false
  let quoted = false
  const lines = text.split(/\r?\n/).map(originalLine => {
    let line = originalLine
    if (!continued) {
      if (/^[ \t]*\[/.test(line)) {
        line = line.replace(/^[ \t]+/, '')
      } else {
        const assignment = line.match(/^[ \t]*([A-Za-z][A-Za-z0-9-]*)[ \t]*=[ \t]*(.*)$/)
        if (assignment) {
          line = `  ${assignment[1]} =${assignment[2] ? ` ${assignment[2]}` : ''}`
        } else if (/^[ \t]*[A-Za-z][A-Za-z0-9-]*(?:[ \t]*(?:[#;].*)?)?$/.test(line)) {
          line = `  ${line.trimStart()}`
        }
      }
      if (!/\\[ \t]+$/.test(line)) line = line.replace(/[ \t]+$/, '')
    }
    const state = continuationState(line, quoted)
    continued = state.continued
    quoted = state.quoted
    return line
  })
  let formatted = lines.join('\n')
  if (formatted && !formatted.endsWith('\n')) formatted += '\n'
  const result = Buffer.from(formatted)
  if (!before.equals(parse(result))) throw new LocalError('Local Git formatting would change settings.')
  return result
}

function formatFish(original) {
  const parse = input => run('fish', ['--no-config', '--no-execute'], input, 'A local Fish configuration is invalid.')
  parse(original)
  const result = run('fish_indent', [], original, 'Unable to format a local Fish configuration.')
  parse(result)
  return result
}

function formatBrew(original) {
  const parse = input =>
    run('brew', ['bundle', 'list', '--all', '--file=-'], input, 'A local Brewfile is invalid.', BREW_ENV)
  const comments = input =>
    run(
      'ruby',
      [
        '-rripper',
        '-e',
        'STDOUT.write(Marshal.dump(Ripper.lex(STDIN.read).filter { |token| token[1] == :on_comment }.map { |token| token[2].rstrip }))',
      ],
      input,
      'Unable to inspect a local Brewfile.',
    )
  const before = parse(original)
  const result = run(
    'rubocop',
    [
      '--cache',
      'false',
      '--config',
      RUBOCOP_CONFIG,
      '--only',
      'Layout',
      '--autocorrect',
      '--stderr',
      '--stdin',
      'Brewfile',
    ],
    original,
    'Unable to format a local Brewfile.',
  )
  if (!before.equals(parse(result))) throw new LocalError('Local Brewfile formatting would change packages.')
  if (!comments(original).equals(comments(result))) {
    throw new LocalError('Local Brewfile formatting would change comments.')
  }
  return result
}

const mode = process.argv[2]
if (process.argv.length !== 3 || !['--check', '--write'].includes(mode)) {
  console.error('Usage: node script/lintLocal.js --check|--write')
  process.exitCode = 2
} else {
  try {
    const changes = []
    for (const {target, type} of localFiles()) {
      const original = readFileSync(target)
      const formatted =
        type === 'fish' ? formatFish(original) : type === 'brew' ? formatBrew(original) : formatGit(original)
      if (!original.equals(formatted)) changes.push({target, formatted})
    }

    if (mode === '--check' && changes.length) {
      throw new LocalError('Local overrides need formatting.')
    }
    for (const {target, formatted} of changes) writeFileSync(target, formatted)
  } catch (error) {
    console.error(error instanceof LocalError ? error.message : 'Unable to access a local override.')
    process.exitCode = 1
  }
}
