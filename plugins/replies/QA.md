# Replies verification

The plugin builds with the published 0.16.0 SDK. The Paseo 0.16.0 and 0.16.0-beta.2 compilers both built its client and server entries from a directory without installed plugin dependencies.

Typecheck, lint, formatting, collection validation, and all 39 targeted tests passed. The tests cover UI registration and cleanup, generation timing, retry, stale responses, draft protection, focus failures, and the existing generation and isolation behavior.

Chromium smoke tests used disposable Paseo daemons, the mock agent provider, and a fixture Claude executable. Both layouts filled the composer with an editable reply and focused it with the cursor at the end.

- The Paseo 0.16.0 app with the stock composer (`11f261973`) kept the pill and disabled choices while a draft was present at 1200px and 390px.
- The patched Paseo 0.17.5 app (`ba97688e3`) showed replies above the input at 1200px and 390px. Typing whitespace dismissed replies, and clearing the draft left them dismissed. The desktop test also verified the heading color in dark mode.

Native iOS, Android, and Electron behavior, live Claude generation, and cross-device settings persistence remain unverified.
