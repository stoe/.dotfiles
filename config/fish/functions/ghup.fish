function ghup --description 'GitHub CLI extension/Copilot updater'
    source "$DFH/script/brew/lib.fish"; or return 1
    _brew_load_ignored_apps "$DFH/script/brew"; or return 1

    section "Updating GitHub CLI extensions"
    formatexec "gh extension upgrade --all"

    section "Updating GitHub Copilot CLI"
    if _brew_cask_is_ignored copilot-cli; or _brew_cask_is_ignored copilot-cli@prerelease
        printf 'Skipping ignored Copilot CLI cask\n'
    else
        formatexec "copilot update"
    end

    section "Updating GitHub Copilot app"
    if _brew_cask_is_ignored github-copilot-app
        printf 'Skipping ignored Copilot app cask\n'
    else
        if set -q _brew_ignored_casks[1]
            brew outdated --cask >/dev/null; or return 1
            set -fx HOMEBREW_NO_AUTO_UPDATE 1
            set -fx HOMEBREW_FORCE_API_AUTO_UPDATE 0
        end
        _brew_check_cask_dependencies "$DFH/script/brew" --casks github-copilot-app; or return 1
        if not contains -- github-copilot-app $_brew_blocked_casks
            formatexec "brew upgrade --greedy --cask github-copilot-app --yes"
        end
    end

    ok "DONE"
end
