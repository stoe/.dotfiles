function fnmup --description 'Update Node.js to the latest LTS version and install global npm packages'
    if not command -sq fnm
        printf 'fnm is not installed.\n' >&2
        return 127
    end

    set -l current_version (fnm current)
    or return $status
    printf 'Current Node.js version: %s\n' "$current_version"

    section 'Updating Node.js'
    fnm install --lts --progress always --use
    or return $status
    set -l new_version (fnm current)
    or return $status
    ok "Node.js updated to $new_version LTS version."

    if test "$current_version" != "$new_version"
        echo

        fnm alias "$new_version" default
        or return $status
        ok "Node.js alias updated to default for version $new_version"

        section 'Installing global npm packages'
        npm install --global corepack eslint npm-check-updates
        or return $status
        ok 'Global npm packages installed.'
    end

    echo
    fnm ls
end
