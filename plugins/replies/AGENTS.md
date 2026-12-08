# Replies prototype

A 508-dev fork of cleiter/paseo-replies, Apache-2.0. Keep LICENSE and attribution.

Client code stays under client/, daemon code under server/, pure contracts under shared/. No DOM APIs. Every text color comes from theme.colors.

Build with the published @getpaseo/plugin 0.16.0 SDK. The pill is compatible with apps and daemons on Paseo 0.16.0-beta.2 or later. Register inline sections only when the app exposes the optional API. Suggestions fill an empty composer with an editable draft. The user sends the draft.

Generation uses a configurable Claude CLI model, no tools/MCP/settings/hooks or saved session, in a temporary directory. Do not weaken that isolation. Do not generate for old idle agents on startup.

After changes run npm run typecheck, npm run lint, the specific affected Vitest files, and npm run format. Commit only task changes. Default runtime ID is `smart-replies`. Do not restart the main daemon.
