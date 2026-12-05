const prettier = 'prettier --config-precedence prefer-file --ignore-path .prettierignore --write'
const fishSyntax = 'fish --no-config -c \'for file in $argv; fish --no-config --no-execute "$file"; or exit 1; end\' --'
const fishTasks = ['fish_indent --write', fishSyntax]
const shellcheck = 'shellcheck -S warning'
const brewSyntax =
  'fish --no-config -c \'for file in $argv; env HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_FORCE_API_AUTO_UPDATE=0 HOMEBREW_NO_ANALYTICS=1 brew bundle list --all --file "$file" >/dev/null; or exit 1; end\' --'
const gitSyntax =
  'fish --no-config -c \'for file in $argv; git config --file "$file" --no-includes --list >/dev/null; or exit 1; end\' --'

export default {
  '*.{js,mjs,cjs,md,yaml,yml}': [prettier, 'eslint --no-warn-ignored'],
  '*.{json,jsonc,jsx,ts,tsx}': prettier,
  '*.code-snippets': `${prettier} --parser jsonc`,
  '*.fish': fishTasks,
  'script/{duti,test,update}': fishTasks,
  'script/brew/{install,cleanup}': fishTasks,
  '*.{sh,bash}': shellcheck,
  '.husky/{pre-commit,pre-push}': shellcheck,
  'script/{bootstrap,setup}': shellcheck,
  '*.rb': 'rubocop --cache false --config config/rubocop/config.yml',
  'Brewfile!(*.json)': brewSyntax,
  '.gitconfig': gitSyntax,
  'package-lock.json':
    "node -e \"for (const file of process.argv.slice(1)) JSON.parse(require('node:fs').readFileSync(file, 'utf8'))\"",
}
