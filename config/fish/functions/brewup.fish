# Homebrew/Mac App Store/formulae updater with interactive or -y confirmation.
function brewup --description 'Interactive Homebrew/mas/cask updater (supports -y)'
    # Only allow -y flag or no arguments
    if test -n "$argv[1]"; and test "$argv[1]" != -y
        abort "Error: Only -y flag is supported."
        return 1
    end

    source "$DFH/script/brew/lib.fish"; or return 1
    _brew_load_ignored_apps "$DFH/script/brew"; or return 1

    section "Homebrew 🍺"
    formatexec "brew --version"

    section "Updating Homebrew"
    formatexec "brew update"
    if set -q _brew_ignored_casks[1]
        set -fx HOMEBREW_NO_AUTO_UPDATE 1
        set -fx HOMEBREW_FORCE_API_AUTO_UPDATE 0
    end

    section "Casks"
    printf '%s> brew outdated --cask%s\n' "$PC_CMD" "$PC_RESET"

    set -l _cask_list
    for _cask in (brew outdated --cask --greedy-latest --verbose | awk '{print $1}')
        if _brew_cask_is_ignored "$_cask"
            printf 'Skipping ignored cask: %s\n' "$_cask"
        else
            set -a _cask_list "$_cask"
        end
    end

    if set -q _cask_list[1]
        _brew_check_cask_dependencies "$DFH/script/brew" --casks $_cask_list; or return 1
        set -l safe_casks
        for _cask in $_cask_list
            contains -- "$_cask" $_brew_blocked_casks; or set -a safe_casks "$_cask"
        end
        set _cask_list $safe_casks
    end

    if test -n "$_cask_list"
        printf '%sOutdated casks:%s\n' "$PC_NOTICE" "$PC_RESET"
        printf '%s\n' $_cask_list

        set -l ask
        if test "$argv[1]" != -y
            question "Update these casks?" "yn"
            read -s -n 1 ask
            printf '%s> %s%s\n' "$PC_ANSWER" "$ask" "$PC_RESET"
        else
            set ask y
        end

        if test "$ask" = y
            printf '%s\n' $_cask_list | xargs brew upgrade --cask --greedy-latest
        else
            ok "OK, not doing anything"
        end
    else
        ok "Nothing to do"
    end

    section "Mac App Store"
    printf '%s> mas outdated%s\n' "$PC_CMD" "$PC_RESET"

    set -l _app_list
    for _app in (mas outdated)
        set -l _id (string match -rg '^\s*([0-9]+)' -- "$_app")
        if contains -- "$_id" $_brew_ignored_mas_ids
            printf 'Skipping ignored app: %s\n' "$_app"
        else
            set -a _app_list "$_app"
        end
    end

    if test -n "$_app_list"
        printf '%sOutdated apps:%s\n' "$PC_NOTICE" "$PC_RESET"
        printf '%s\n' $_app_list

        set -l ask
        if test "$argv[1]" != -y
            question "Update these apps?" "yn"
            read -s -n 1 ask
            printf '%s> %s%s\n' "$PC_ANSWER" "$ask" "$PC_RESET"
        else
            set ask y
        end

        if test "$ask" = y
            printf '%s\n' $_app_list | awk '{print $1}' | xargs mas upgrade
        else
            ok "OK, not doing anything"
        end
    else
        ok "Nothing to do"
    end

    section "Formulae"
    printf '%s> brew outdated --formula%s\n' "$PC_CMD" "$PC_RESET"

    set -l _brew_list (brew outdated --formula --verbose | awk '{print $1}')

    if test -n "$_brew_list"
        printf '%sOutdated packages:%s\n' "$PC_NOTICE" "$PC_RESET"
        printf '%s\n' $_brew_list

        set -l ask
        if test "$argv[1]" != -y
            question "Update these packages?" "yn"
            read -s -n 1 ask
            printf '%s> %s%s\n' "$PC_ANSWER" "$ask" "$PC_RESET"
        else
            set ask y
        end

        if test "$ask" = y
            printf '%s\n' $_brew_list | xargs brew upgrade --formula
        else
            ok "OK, not doing anything"
        end
    else
        ok "Everything is up to date"
    end

    section "Running brew cleanup and doctor"
    formatexec "brew cleanup"
    formatexec "brew doctor"

    ok "DONE 🍻"
end
