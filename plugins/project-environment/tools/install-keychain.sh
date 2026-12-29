#!/bin/bash
# Explicit one-time setup. Never run from plugin install or startup.
set -euo pipefail
umask 077
[[ $(/usr/bin/uname -s) == Darwin && $EUID != 0 && $HOME == /* ]] || exit 1
cd "$(dirname "$0")"
dir="$HOME/.paseo-environment-keychain"
target="$dir/paseo-environment-key"
if [[ ! -e "$dir" ]]; then /bin/mkdir -m 700 "$dir"; fi
[[ ! -L "$dir" && -d "$dir" && -O "$dir" && $(/usr/bin/stat -f %Lp "$dir") == 700 ]] || exit 1
if [[ -e "$target" || -L "$target" ]]; then
  echo "Existing helper found. Refusing to replace it." >&2
  exit 1
fi
work=$(/usr/bin/mktemp -d "$dir/.build.XXXXXXXX")
trap '/bin/rm -f "$work/helper"; /bin/rmdir "$work"' EXIT
/usr/bin/xcrun clang -O2 -framework Security keychain.c -o "$work/helper"
/usr/bin/codesign --force --sign - --identifier dev.paseo.project-environment.keychain "$work/helper"
/usr/bin/codesign --verify --strict "$work/helper"
/bin/chmod 700 "$work/helper"
/bin/ln "$work/helper" "$target"
echo "Keychain helper installed. Reopen Project Environment settings."
