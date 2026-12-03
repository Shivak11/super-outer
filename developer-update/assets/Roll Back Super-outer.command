#!/bin/zsh
set -u

bundle_dir="${0:A:h}"
clear
print "SUPER-OUTER v__SUPER_OUTER_VERSION__ — ROLL BACK"
print ""
print "This restores the Claude Code, Codex and Cursor files from before the latest update."
print "It works without a network, from the verified copy the install kept."
print "The separate OUTER 2.1 and v3 recovery archives will remain available."
print ""
read "reply?Continue? Type ROLLBACK: "
if [[ "$reply" != "ROLLBACK" ]]; then
  print "Nothing changed."
  read -k 1 "?Press any key to close."
  print ""
  exit 0
fi

node "$bundle_dir/marketplace/plugins/super-outer/scripts/install-from-github.mjs" rollback --from-bundle "$bundle_dir"
exit_code=$?
print ""
read -k 1 "?Press any key to close."
print ""
exit $exit_code
