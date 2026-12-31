# @mboard/integrations

Everything outside the app, behind interfaces of `@mboard/domain`:

- BMW CarData: REST and MQTT for the owner's own account, the deterministic mock, the list of supported values and the encryption of tokens.
- The CarData archive (XML), email through Resend, private file storage, image processing, the offline list of towns and the ZIP export.

Tests never contact a provider: the guard in `test/` refuses outside connections. See [docs/BMW_INTEGRATION.md](../../docs/BMW_INTEGRATION.md); the project's current state is in [docs/PROGRESS.md](../../docs/PROGRESS.md).
