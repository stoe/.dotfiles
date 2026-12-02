function cleanup --description 'Recursively delete .DS_Store files'
    command find "$PWD" \( -path "$HOME/Library/CloudStorage" -o -path "$HOME/Library/CloudStorage/*" \) -prune -o -name "*.DS_Store" -type f -exec /bin/rm -f {} +
end
