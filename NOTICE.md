# NOTICE

- Credentials are encrypted locally with AES-256-GCM; the key is protected by Windows DPAPI by default or by a user master passphrase.
- No credential plaintext is ever written to the chat log, HTTP responses, or tool results; reads return masked values or copy to the clipboard with a short TTL.
- Optional breach check sends only the first 5 hex digits of a SHA-1 hash of the password to an online source, gated by an explicit click.
