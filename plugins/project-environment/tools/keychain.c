// Build once on the Mac. Use the file-based login keychain of the logged-in
// account. No password arguments, synchronization, UI prompts or key enumeration.
#include <Security/Security.h>
#include <unistd.h>
#include <stdio.h>
#include <string.h>
#include <uuid/uuid.h>
#include <stdlib.h>
#include <limits.h>

int main(int argc, char **argv) {
    uuid_t identifier;
    if (argc != 3 || uuid_parse(argv[2], identifier) != 0) return 2;
    const char *home = getenv("HOME");
    char file[PATH_MAX];
    if (!home || snprintf(file, sizeof file, "%s/Library/Keychains/login.keychain-db", home) >= (int)sizeof file) return 2;
    SecKeychainRef login = NULL;
    SecKeychainStatus status;
    if (SecKeychainSetUserInteractionAllowed(false) != errSecSuccess ||
        SecKeychainOpen(file, &login) != errSecSuccess ||
        SecKeychainGetStatus(login, &status) != errSecSuccess ||
        !(status & kSecUnlockStateStatus)) return 1;
    const char *service = "Paseo Project Environment";
    const char *account = argv[2];
    const UInt32 sl = (UInt32)strlen(service), al = (UInt32)strlen(account);
    if (!strcmp(argv[1], "create")) {
        char input[65];
        if (isatty(STDIN_FILENO) || fread(input, 1, sizeof input, stdin) != 64) return 2;
        input[64] = 0;
        if (strspn(input, "0123456789abcdef") != 64) return 2;
        OSStatus result = SecKeychainAddGenericPassword(login, sl, service, al, account, 64, input, NULL);
        for (size_t i = 0; i < sizeof input; ++i) ((volatile char *)input)[i] = 0;
        return result == errSecSuccess ? 0 : 1;
    }
    if (strcmp(argv[1], "read") || isatty(STDOUT_FILENO)) return 2;
    UInt32 length = 0;
    void *bytes = NULL;
    if (SecKeychainFindGenericPassword(login, sl, service, al, account, &length, &bytes, NULL) != errSecSuccess) return 1;
    int ok = length == 64 && fwrite(bytes, 1, length, stdout) == length;
    SecKeychainItemFreeContent(NULL, bytes);
    return ok ? 0 : 1;
}
