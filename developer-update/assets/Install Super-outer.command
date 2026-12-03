#!/bin/zsh
set -u

bundle_dir="${0:A:h}"
saved_choice="$HOME/.super-outer/components.json"
clear
print "SUPER-OUTER v__SUPER_OUTER_VERSION__ — DEVELOPER UPDATE"
print ""
print "This will install Super-outer globally for Claude Code, Codex and Cursor where present."
print "It first asks GitHub whether this exact version passed its checks, and"
print "installs the copy GitHub built. It needs the gh command, signed in to an"
print "account that can see Shivak11/super-outer."
print "OUTER 2.1 and v3 will be deactivated and backed up, not deleted."
print ""
print "Super-outer can also install one optional part:"
print "  1) Learning skills: Brief me and Meditate, for Claude Code and Codex"
print "  2) No optional part"
if [[ -f "$saved_choice" ]]; then
  read "choice?Choose 1 or 2, or press Return to keep your current choice: "
else
  read "choice?Choose 1 or 2 (press Return for 1): "
fi
case "$choice" in
  1) components=(--components skills) ;;
  2) components=(--components none) ;;
  "")
    if [[ -f "$saved_choice" ]]; then components=(); else components=(--components skills); fi
    ;;
  *)
    print "That was not 1 or 2. Nothing changed."
    read -k 1 "?Press any key to close."
    print ""
    exit 0
    ;;
esac
print ""
read "reply?Continue? Type YES: "
if [[ "$reply" != "YES" ]]; then
  print "Nothing changed."
  read -k 1 "?Press any key to close."
  print ""
  exit 0
fi

# The installer checks this package's commit with GitHub and installs the bundle
# GitHub built for it. Nothing is installed from these unzipped files themselves.
node "$bundle_dir/marketplace/plugins/super-outer/scripts/install-from-github.mjs" --from-bundle "$bundle_dir" "${components[@]}"
exit_code=$?
print ""
if [[ $exit_code -eq 0 ]]; then
  print "Done. Restart Claude Code and Codex before the next task."
elif [[ $exit_code -eq 3 ]]; then
  print "Installed, pending your review. Open Codex, type /hooks, review and trust"
  print "the Super-outer entries, then start a new session."
elif [[ $exit_code -eq 6 ]]; then
  print "Installed, but the hooks are not proved to run yet. See the lines above."
elif [[ $exit_code -eq 5 ]]; then
  print "Nothing was installed. See the reason above."
else
  print "The update did not complete. The installer restored the prior state."
fi
read -k 1 "?Press any key to close."
print ""
exit $exit_code
