function machine_context --description 'Print work or personal for this Mac (supports --refresh, --signin)'
    argparse refresh signin -- $argv; or return 2

    set -l work_name "$WORK_MACHINE_NAME"
    set -l personal_name "$PERSONAL_MACHINE_NAME"

    # Read 1Password only when needed and signed in, so shell startup never
    # prompts. --signin is for interactive scripts that may prompt.
    if set -q _flag_refresh; or test -z "$work_name"; or test -z "$personal_name"
        if command -sq op
            if set -q _flag_signin; and not command op whoami >/dev/null 2>&1
                printf '🔐 Not signed in; running op signin to read machine names\n' >&2
                command op signin >&2
            end

            if command op whoami >/dev/null 2>&1
                for kind in WORK PERSONAL
                    set -l name (command op read "op://Private/brewfiles/$kind"_MACHINE/name 2>/dev/null)
                    test -n "$name"; or continue

                    # Cache across sessions unless a global/env value shadows it
                    if set -qg "$kind"_MACHINE_NAME
                        set -g "$kind"_MACHINE_NAME "$name"
                    else
                        set -U "$kind"_MACHINE_NAME "$name"
                    end
                end
                set work_name "$WORK_MACHINE_NAME"
                set personal_name "$PERSONAL_MACHINE_NAME"
            end
        end
    end

    set -l hosts (string lower -- (command hostname) (command hostname -s) | path sort -u)
    set -l matches
    test -n "$work_name"; and contains -- (string lower -- "$work_name") $hosts; and set -a matches work
    test -n "$personal_name"; and contains -- (string lower -- "$personal_name") $hosts; and set -a matches personal

    if test (count $matches) -ne 1
        test (count $matches) -gt 1; and printf 'machine_context: hostname matches both work and personal\n' >&2
        return 1
    end
    echo $matches
end
