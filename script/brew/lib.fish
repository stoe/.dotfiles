#!/usr/bin/env fish

#/ DESCRIPTION:
#/   Shared helpers sourced by script/brew/install and script/brew/cleanup.

# Resolves WORK_MACHINE_NAME / PERSONAL_MACHINE_NAME from 1Password, falling
# back to already-exported environment variables, and exports both globally
# for the sourcing script.
function _brew_resolve_machine_names
    set -l work_name "$WORK_MACHINE_NAME"
    set -l personal_name "$PERSONAL_MACHINE_NAME"

    if command -sq op
        set -l op_status (op whoami 2>&1)
        if test $status -ne 0; or string match -qi '*account is not signed in*' -- $op_status
            section 1password "🔐 Not signed in; running 'op signin' to read machine names"
            op signin
        end

        if op whoami >/dev/null 2>&1
            set work_name (op read 'op://Private/brewfiles/WORK_MACHINE/name')
            set personal_name (op read 'op://Private/brewfiles/PERSONAL_MACHINE/name')
        end
    end

    set -g WORK_MACHINE_NAME $work_name
    set -g PERSONAL_MACHINE_NAME $personal_name
end

# Aborts with a message if the given file doesn't exist.
function _brew_require_file
    set -l path $argv[1]
    set -l label $argv[2]

    if not test -f "$path"
        abort "$label not found"
        exit 1
    end
end

function _brew_source_files
    for brewfile in "$argv[1]"/Brewfile*
        test -f "$brewfile"; or continue
        switch (path basename -- "$brewfile")
            case Brewfile.local '*.lock.json'
                continue
        end
        printf '%s\n' "$brewfile"
    end
end

# Ignore declarations apply across machines, whether or not the app path exists.
function _brew_load_ignored_apps
    set -l brew_dir $argv[1]
    set -g _brew_ignored_entries
    set -g _brew_ignored_casks
    set -g _brew_ignored_mas_ids

    if not test -f "$brew_dir/Brewfile"
        printf 'Brewfile not found in %s\n' "$brew_dir" >&2
        return 1
    end

    for brewfile in (_brew_source_files "$brew_dir")
        if not test -r "$brewfile"
            printf 'Cannot read %s\n' "$brewfile" >&2
            return 1
        end

        while read -l line
            string match -qr '^\s*#\s*cleanup-ignore-app(?:\s|$)' -- "$line"; or continue
            set -l entry (string match -rg '^\s*#\s*cleanup-ignore-app\s+"[^"]+"\s+((?:mas|cask)\s*\(?\s*["\x27][^"\x27]+["\x27].*)$' -- "$line")
            set -l cask (string match -rg '^cask\s*\(?\s*["\x27]([^"\x27]+)["\x27]' -- "$entry")
            set -l mas_id (string match -rg '^mas\s*\(?\s*["\x27][^"\x27]+["\x27]\s*,.*?\bid:\s*([0-9]+)\b' -- "$entry")

            if test -n "$cask"
                contains -- "$cask" $_brew_ignored_casks; and continue
                set -ga _brew_ignored_casks "$cask"
            else if test -n "$mas_id"
                contains -- "$mas_id" $_brew_ignored_mas_ids; and continue
                set -ga _brew_ignored_mas_ids "$mas_id"
            else
                printf 'Invalid cleanup-ignore-app in %s: %s\n' "$brewfile" "$line" >&2
                return 1
            end
            set -ga _brew_ignored_entries "$entry"
        end <"$brewfile"
    end
    return 0
end

function _brew_cask_is_ignored
    set -l token (string lower -- (string replace -r '^.*/' '' -- "$argv[1]"))
    for ignored in $_brew_ignored_casks
        set -l ignored_token (string lower -- (string replace -r '^.*/' '' -- "$ignored"))
        test "$token" = "$ignored_token"; and return 0
    end
    return 1
end

function _brew_any_editor_is_ignored
    for editor in visual-studio-code visual-studio-code@insiders vscodium cursor
        _brew_cask_is_ignored "$editor"; and return 0
    end
    return 1
end

function _brew_cask_skip_tokens
    set -l casks $_brew_ignored_casks
    # Homebrew can refer to a cask by its qualified or short token.
    for cask in $_brew_ignored_casks
        set -l token (string replace -r '^.*/' '' -- "$cask")
        contains -- "$token" $casks; or set -a casks "$token"
    end
    for cask in (string match -rg '^\s*cask\s*\(?\s*["\x27]([^"\x27]+)' <$argv[1])
        if _brew_cask_is_ignored "$cask"; and not contains -- "$cask" $casks
            set -a casks "$cask"
        end
    end
    set -q casks[1]; and printf '%s\n' $casks
    return 0
end

function _brew_check_cask_dependencies
    set -l brew_dir $argv[1]
    set -e argv[1]
    set -g _brew_blocked_casks
    set -g _brew_pending_casks
    set -q _brew_ignored_casks[1]; or return 0

    set -lx HOMEBREW_DEVELOPER 1
    set -l result (command brew ruby "$brew_dir/check-casks.rb" -- (count $_brew_ignored_casks) $_brew_ignored_casks $argv)
    or return 1

    set -l ready false
    for line in $result
        set -l fields (string split -m 1 \t -- "$line")
        switch "$fields[1]"
            case BLOCKED PENDING
                if not set -q fields[2]; or test -z "$fields[2]"
                    printf 'Invalid cask dependency check output\n' >&2
                    return 1
                end
                set -ga _brew_blocked_casks "$fields[2]"
                test "$fields[1]" = PENDING; and set -ga _brew_pending_casks "$fields[2]"
            case READY
                set ready true
            case '*'
                printf 'Unexpected cask dependency check output: %s\n' "$line" >&2
                return 1
        end
    end
    if test "$ready" != true
        printf 'Cask dependency check did not finish\n' >&2
        return 1
    end
    return 0
end

function _brew_pending_casks_resolved
    for cask in $argv
        contains -- "$cask" $_brew_blocked_casks; or return 0
    end
    return 1
end

function _brew_source_is_active
    switch "$argv[1]"
        case Brewfile.work 'Brewfile.work.*'
            test "$argv[2]" = Brewfile.work
        case Brewfile.personal 'Brewfile.personal.*'
            test "$argv[2]" = Brewfile.personal
        case '*'
            return 0
    end
end

function _brew_vscode_extensions
    set -l machine_brewfile $argv[2]
    set -l seen
    for brewfile in (_brew_source_files "$argv[1]")
        _brew_source_is_active (path basename -- "$brewfile") "$machine_brewfile"; or continue
        for extension in (string match -rg '^\s*vscode\s*\(?\s*["\x27]([^"\x27]+)' <"$brewfile")
            set -l key (string lower -- "$extension")
            contains -- "$key" $seen; and continue
            set -a seen "$key"
            printf '%s\n' "$extension"
        end
    end
    return 0
end

function _brew_write_source
    set -l brewfile $argv[1]
    set -l active $argv[2]
    set -l skip_vscode $argv[3]

    if test "$active" = false
        printf 'if false # dotfiles-inactive\n'; or return 1
    end
    if test "$active" = true; and test "$skip_vscode" = true
        while read -l line
            set -l vscode_entry false
            if string match -qr '^\s*vscode(?:\s|\(|["\x27])' -- "$line"
                set vscode_entry true
                printf 'if false # dotfiles-vscode\n'; or return 1
            end
            printf '%s\n' "$line"; or return 1
            if test "$vscode_entry" = true
                printf 'end # dotfiles-vscode\n'; or return 1
            end
        end <"$brewfile"
    else
        cat "$brewfile"; or return 1
    end
    printf '\n'; or return 1
    if test "$active" = false
        printf 'end # dotfiles-inactive\n'; or return 1
    end
    return 0
end

# Keep inactive sources in the combined file without activating their entries.
function _brew_write_local_brewfile
    set -l brew_dir $argv[1]
    set -l machine_brewfile $argv[2]
    set -l operation $argv[3]

    for brewfile in (_brew_source_files "$brew_dir")
        set -l name (path basename -- "$brewfile")
        set -l active true
        set -l skip_vscode false
        _brew_source_is_active "$name" "$machine_brewfile"; or set active false
        if test "$name" = Brewfile.vsc; and test "$operation" = install
            set active false
        end
        # Sync extensions separately so Homebrew cannot launch an ignored editor.
        test "$operation" = install; and set skip_vscode true

        printf '\n# Source: %s\n' "$name"; or return 1
        _brew_write_source "$brewfile" "$active" "$skip_vscode"; or return 1
    end

    if test "$operation" = cleanup; and set -q _brew_ignored_entries[1]
        printf '\n# Ignored apps\n'; or return 1
        printf '%s\n' $_brew_ignored_entries; or return 1
        for cask in $_brew_ignored_casks
            set -l token (string replace -r '^.*/' '' -- "$cask")
            if test "$token" != "$cask"; and not contains -- "$token" $_brew_ignored_casks
                printf 'cask "%s"\n' "$token"; or return 1
            end
        end
    end
    return 0
end

function _brew_install_base_bundle
    set -l brew_dir $argv[1]
    _brew_load_ignored_apps "$brew_dir"; or return 1

    set -l brewfile "$brew_dir/Brewfile"
    if set -q _brew_ignored_casks[1]
        brew bundle list --cask --file "$brewfile" >/dev/null; or return 1
        set -fx HOMEBREW_NO_AUTO_UPDATE 1
        set -fx HOMEBREW_FORCE_API_AUTO_UPDATE 0
    end
    _brew_check_cask_dependencies "$brew_dir" --brewfile "$brewfile"; or return 1
    set -l pending_casks $_brew_pending_casks
    set -l temporary_brewfile
    # Preserve bootstrap's normal bundle behavior unless an editor is ignored.
    if _brew_any_editor_is_ignored
        and string match -qr '^\s*vscode(?:\s|\(|["\x27])' <$brewfile
        set temporary_brewfile (mktemp -t dotfiles-brew.XXXXXX); or return 1
        function _brew_cleanup_base_brewfile --on-event fish_exit --inherit-variable temporary_brewfile
            command rm -f "$temporary_brewfile" "$temporary_brewfile.lock.json"
        end
        if not _brew_write_source "$brewfile" true true >"$temporary_brewfile"
            command rm -f "$temporary_brewfile"
            functions -e _brew_cleanup_base_brewfile
            return 1
        end
        set brewfile "$temporary_brewfile"
    end

    set -l mas_skip_values $HOMEBREW_BUNDLE_MAS_SKIP $_brew_ignored_mas_ids
    set -l cask_skip_base $HOMEBREW_BUNDLE_CASK_SKIP (_brew_cask_skip_tokens "$brewfile")
    set -l cask_skip_values $cask_skip_base $_brew_blocked_casks
    set -lx HOMEBREW_BUNDLE_MAS_SKIP (string join ' ' -- $mas_skip_values)
    set -lx HOMEBREW_BUNDLE_CASK_SKIP (string join ' ' -- $cask_skip_values)
    set -q mas_skip_values[1]; or set -e HOMEBREW_BUNDLE_MAS_SKIP
    set -q cask_skip_values[1]; or set -e HOMEBREW_BUNDLE_CASK_SKIP

    brew bundle --file "$brewfile"
    set -l result $status
    if test $result -eq 0; and set -q pending_casks[1]
        if _brew_check_cask_dependencies "$brew_dir" --brewfile "$brewfile"
            if _brew_pending_casks_resolved $pending_casks
                set cask_skip_values $cask_skip_base $_brew_blocked_casks
                set -lx HOMEBREW_BUNDLE_CASK_SKIP (string join ' ' -- $cask_skip_values)
                set -q cask_skip_values[1]; or set -e HOMEBREW_BUNDLE_CASK_SKIP
                brew bundle --file "$brewfile"
                set result $status
            end
            if set -q _brew_pending_casks[1]
                printf 'Unable to inspect casks after tapping: %s\n' (string join ', ' -- $_brew_pending_casks) >&2
                set result 1
            end
        else
            set result 1
        end
    end
    if test -n "$temporary_brewfile"
        command rm -f "$temporary_brewfile" "$temporary_brewfile.lock.json"
        functions -e _brew_cleanup_base_brewfile
    end
    return $result
end

# Removes a temporary Brewfile.local (+ lock) if present. `rm` is trash(1)
# here (see functions/rm.fish), which pops a Finder alert on a missing path
# instead of silently ignoring it like GNU/BSD `rm -f`, so each path is
# guarded.
function _brew_clean_local_brewfile
    set -l brewfile_local $argv[1]

    test -f "$brewfile_local"; and rm "$brewfile_local"
    test -f "$brewfile_local.lock.json"; and rm "$brewfile_local.lock.json"
end

# Reports installed fish version(s), for diffing before/after a brew
# operation that may add or remove a Cellar version.
function _brew_fish_version
    brew list --versions fish 2>/dev/null
end

# Warns when fish's installed version(s) changed: any already-running fish
# shell keeps a stale `status fish-path` (Tide's `fish_prompt.fish` embeds it
# via `eval`) pointing at the now-gone Cellar dir until the shell is
# restarted.
function _brew_warn_if_fish_changed
    set -l before $argv[1]
    set -l after $argv[2]

    if test -n "$before"; and test "$before" != "$after"
        printf '\n\033[38;5;220m⚠ fish was updated (%s → %s). Restart your shell (`exec fish` or a new terminal tab) to avoid stale fish-path errors in the prompt.\033[0m\n' \
            (string replace 'fish ' '' -- $before) (string replace 'fish ' '' -- $after)
    end
end

# Records the "section › category" label of every active Brewfile entry. The
# section comes from `#/ section ---` lines; the category from a `# Category`
# comment that directly follows a blank line, so inline notes and
# commented-out entries are not mistaken for categories.
function _brew_load_categories
    set -g _brew_category_names
    set -g _brew_category_keys
    set -g _brew_category_labels

    for brewfile in $argv
        set -l section
        set -l category
        set -l previous ''
        set -l inactive false

        while read -l line
            if test "$line" = 'if false # dotfiles-vscode'; or test "$line" = 'end # dotfiles-vscode'
                continue
            end
            if test "$line" = 'if false # dotfiles-inactive'
                set inactive true
                continue
            else if test "$line" = 'end # dotfiles-inactive'
                set inactive false
                set previous ''
                continue
            end
            test "$inactive" = false; or continue

            if string match -qr '^#/' -- "$line"
                set -l title (string replace -r '^#/\s*' '' -- "$line" \
                    | string replace -r '\s*-+$' '' \
                    | string replace -r '^brew ' '' \
                    | string replace -r '^\((\w+)\) ' '$1 ')
                if test -n "$title"
                    set section $title
                    set category
                end
            else if string match -qr '^#' -- "$line"
                if test -z "$previous"
                    and not string match -qr '^#\s*(tap|brew|cask|mas|vscode|cleanup-ignore-app)(?:\s|\(|["\x27])' -- "$line"
                    set category (string replace -r '^#\s*' '' -- "$line")
                end
            else
                set -l name (string match -rg '^\s*(?:tap|brew|cask|mas|vscode)\s*\(?\s*["\x27]([^"\x27]+)' -- "$line")
                if test -n "$name"
                    set -a _brew_category_names $name
                    set -a _brew_category_keys (string lower -- $name)
                    set -a _brew_category_labels (string join ' › ' -- $section $category)
                end
            end
            set previous $line
        end <$brewfile
    end
end

# Prints the category label of the entry that the given text starts with,
# preferring the longest match so "1Password for Safari" beats "1password".
function _brew_category_label
    set -l text (string lower -- "$argv[1]")
    set -l best 0
    set -l best_length 0

    for index in (seq (count $_brew_category_keys))
        set -l key $_brew_category_keys[$index]
        set -l key_length (string length -- "$key")
        test $key_length -gt $best_length; or continue

        if test "$text" = "$key"
            or test (string sub -l (math $key_length + 1) -- "$text") = "$key "
            set best $index
            set best_length $key_length
        end
    end

    test $best -gt 0; or return 1
    printf '%s\n' $_brew_category_labels[$best]
end

# The optional second argument overrides the line ending (see
# _brew_annotate_categories).
function _brew_category_heading
    set -l eol \n
    set -q argv[2]; and set eol $argv[2]
    printf '%s── %s%s%s' "$BLUE" "$argv[1]" "$NC" "$eol"
end

# Passes output through, printing a category heading whenever a
# "Using/Installing/Upgrading/Tapping/Skipping <entry>" line, or a
# `brew bundle check --verbose` "→ <Type> <entry> needs to be ..." line,
# starts a new one. Pass "--raw" while script(1) holds the terminal in raw
# mode: a bare \n then no longer returns to column 0, so lines end in \r\n.
function _brew_annotate_categories
    set -l current
    set -l eol \n
    test "$argv[1]" = --raw; and set eol \r\n

    while read -l line
        set line (string replace -r '\r$' '' -- "$line")
        set -l plain (string replace -ra '\e\[[0-9;?]*[A-Za-z]|\r' '' -- "$line")
        set -l entry (string match -rg '^(?:Using|Installing|Upgrading|Tapping|Skipping)\s+(.+)$' -- "$plain")
        or set entry (string match -rg '^→\s+\S+\s+(.+?)\s+needs to be\b' -- "$plain")

        if test -n "$entry"
            set -l label (_brew_category_label "$entry")
            if test -n "$label"; and test "$label" != "$current"
                set current $label
                _brew_category_heading $label $eol
            end
        end

        printf '%s%s' "$line" "$eol"
    end
end

# Runs a command with category headings added to its output. On a terminal
# it runs under script(1): Homebrew only line-buffers piped output under CI,
# and a pseudo-terminal also keeps its colors and progress output.
function _brew_run_with_categories
    printf '%s> %s%s\n' "$DIM" "$argv" "$NC"

    set -l result
    if test -t 0; and test -t 1
        script -q /dev/null $argv | _brew_annotate_categories --raw
        set result $pipestatus[1]
    else
        $argv 2>&1 | _brew_annotate_categories
        set result $pipestatus[1]
    end

    return $result
end

# Prints every loaded entry grouped under its category heading.
function _brew_print_category_overview
    set -l total (count $_brew_category_names)
    test $total -gt 0; or return 0

    set -l start 1
    for index in (seq $total)
        set -l next (math $index + 1)
        if test $index -eq $total
            or test "$_brew_category_labels[$next]" != "$_brew_category_labels[$index]"
            _brew_category_heading $_brew_category_labels[$index]
            printf '   %s\n' (string join ', ' -- $_brew_category_names[$start..$index])
            set start $next
        end
    end
end
