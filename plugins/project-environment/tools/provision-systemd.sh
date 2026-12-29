#!/usr/bin/env bash
# Run explicitly as root on the service host. Never loaded by the plugin.
set -euo pipefail
umask 077
[[ $EUID == 0 ]] || { echo 'Run as root' >&2; exit 1; }
unit=${1:-paseo.service}
[[ $unit =~ ^[a-zA-Z0-9_.@-]+\.service$ ]] || exit 2
systemctl cat "$unit" >/dev/null
dir=/etc/credstore.encrypted
credential="$dir/paseo-environment"
dropin="/etc/systemd/system/$unit.d"
install -d -m 0700 "$dir"
install -d -m 0755 "$dropin"
[[ ! -e "$credential" && ! -e "$dropin/80-project-environment.conf" ]] || {
  echo "Existing configuration found. Refusing to replace keys." >&2
  exit 1
}
work=$(mktemp -d "$dir/.paseo.XXXXXXXX")
trap 'rm -f "$work/key"; rmdir "$work"' EXIT
openssl rand -hex 32 | systemd-creds encrypt --name=paseo-environment --with-key=host+tpm2 - "$work/key"
systemd-creds decrypt --name=paseo-environment "$work/key" - >/dev/null
ln "$work/key" "$credential"
set -C
printf '[Service]\nLoadCredentialEncrypted=paseo-environment:%s\n' "$credential" > "$dropin/80-project-environment.conf"
echo 'Credential staged. Apply at the next approved daemon restart. No service restarted.'
