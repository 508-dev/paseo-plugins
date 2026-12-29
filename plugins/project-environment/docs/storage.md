# Local encryption

One configuration covers the current daemon's Project Environment storage. Setup is opt-in per host. No key material belongs in a chat, command argument, repository, environment variable, or plugin preference. Use a trusted client and an authenticated connection.

## Choose the key store

- **macOS desktop** uses a native helper with the login keychain. From this plugin directory, inspect `tools/keychain.c`, build it once with `xcrun clang -O2 -framework Security tools/keychain.c -o paseo-environment-key`, and install the executable with `sudo install -d /usr/local/libexec` and `sudo install -m 755 paseo-environment-key /usr/local/libexec/paseo-environment-key`. Keep the same binary and signing identity. It works after login when that keychain is unlocked. Pre-login servers, locked keychains and unapproved helper identities cannot unlock silently. Replacing the helper may require recovery.
- **Linux desktop** uses Secret Service through `/usr/bin/secret-tool` (libsecret-tools on Debian/Ubuntu). The daemon needs the user's desktop D-Bus session and an unlocked default collection. Check that the collection is persistent and secured.
- **Linux system services** can use a credential named `paseo-environment`. Review `tools/provision-systemd.sh`. An administrator can run `sudo bash tools/provision-systemd.sh paseo.service` once on a TPM2 host. This creates a machine-bound encrypted credential and a unit drop-in. It does not restart Paseo. Use the next separately approved maintenance window to reload systemd and restart the service before selecting systemd. Keep a recovery key independent of this machine in case the TPM or installation changes. The plugin reads the service credential from the systemd credentials directory. It cannot tell how an administrator provisioned that credential.
- **Passphrase** is the portable fallback. Use a unique high-entropy passphrase of at least 14 characters. Enter it after each plugin reload or daemon restart. No automatic fallback to another provider occurs.

Setup verifies a new wrapping key by retrieving it again. If the recommended provider does not work, fix its setup or explicitly choose another option. **Change key storage** replaces the active wrapping key without rewriting the data. Preserve the independent recovery key. Old keychain items and backup headers may still work with their corresponding backups.

## Migration and recovery

The review shows totals for saved scope documents and variables. Save the recovery key in an independent secure location and enter it again to confirm. Keep the host idle during migration. Retry after running commands finish. A changed inventory requires a new review.

Each complete document, including `broker.json`, is encrypted with AES-256-GCM, a fresh 96-bit nonce and authenticated installation and relative file identity. The per-installation random data key has separate provider and recovery wraps in `security.json`. The passphrase provider uses scrypt with a random salt, N=131072, r=8 and p=1. File names and sizes remain visible. The plugin verifies encrypted copies against the original JSON before switching. The authenticated journal resumes an interrupted switch when the key is available. Leave the complete directory in place.

If locked, open **Storage & security** and retry or use the recovery key. After recovery, change the provider if necessary. Existing agent URLs resume on the saved broker port. Agents started while locked may need a new session for tool injection. No credential-dependent operation is available while locked.

Back up the entire plugin data directory with the key kept separately. The encrypted migration snapshot under `encrypted-backup/<installation-id>` contains the original broker, scope tree and key header. For disaster recovery, stop the plugin during an approved maintenance window, preserve the current directory, restore a verified complete snapshot into an empty private directory with the same relative layout, and unlock using a compatible version. Restoring the migration snapshot loses later changes. Never run a plaintext-only version over encrypted data. Never delete security files to recover access.

Encryption mitigates disclosure of offline copies. It cannot isolate a malicious process running as the daemon user, protect past plaintext backups, or revoke values previously passed to commands. A service credential or unlocked desktop collection can be accessible to other processes under the same account. IronProxy constrains supported requests. The separate `KeyProvider` and `SecretProvider` contracts keep future vault references independent of local key management.
