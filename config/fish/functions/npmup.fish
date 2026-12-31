# NPM global package updater with confirmation.
function npmup --description 'NPM global package updater with confirmation (supports -y)'
    # Only allow -y flag or no arguments
    if test -n "$argv[1]"; and test "$argv[1]" != -y
        abort "Error: Only -y flag is supported."
        return 1
    end

    # A locally defined npm wrapper manages its own registry, so skip the
    # checks that assume the default one
    set -l doctor_checks ping registry environment cache
    if functions -q npm
        set doctor_checks environment cache
    end

    section "Updating NPM global packages"
    printf '%s> npm outdated --global%s\n' "$PC_CMD" "$PC_RESET"

    set -l outdated (npm outdated --global --depth=0)
    set -l outdated_status $status

    if test "$outdated_status" -eq 1; and set -q outdated[2]; and string match -q 'Package *Current*Wanted*Latest*' -- "$outdated[1]"
        printf '%sOutdated packages:%s %s\n' "$PC_NOTICE" "$PC_RESET" (math (count $outdated) - 1)
        printf '%s\n' $outdated

        set -l ask
        if test "$argv[1]" != -y
            question "Update these packages?" yn
            read -s -n 1 ask
            printf '%s> %s%s\n' "$PC_ANSWER" "$ask" "$PC_RESET"
        else
            set ask y
        end

        if test "$ask" = y
            set -l update_args update --global --omit=dev --omit=optional --omit=peer --depth=0 --install-strategy=shallow
            printf '%s> %s%s\n' "$PC_CMD" (string join ' ' -- npm $update_args) "$PC_RESET"
            npm $update_args; or return $status
        else
            ok "OK, not doing anything"
        end
    else if test "$outdated_status" -eq 0
        ok "Everything is up to date"
    else
        abort "Could not check for outdated global npm packages"
        return "$outdated_status"
    end

    if command -sq fnm
        set -l fnm_current_version (fnm current 2>/dev/null)

        if test -n "$fnm_current_version"; and test "$fnm_current_version" != system; and test "$fnm_current_version" != none
            set -l fnm_dir (set -q FNM_DIR; and echo $FNM_DIR; or echo "$HOME/.local/share/fnm")
            set -l fnm_node_bin "$fnm_dir/node-versions/$fnm_current_version/installation/bin"

            if test -d "$fnm_node_bin"
                fish_add_path --prepend "$fnm_node_bin"
            end
        end
    end

    printf '%s> %s%s\n' "$PC_CMD" (string join ' ' -- npm doctor $doctor_checks) "$PC_RESET"
    npm doctor $doctor_checks; or return $status

    ok "Node\t"(node --version)
    ok "NPM\tv"(command npm --version)

    ok DONE
end
