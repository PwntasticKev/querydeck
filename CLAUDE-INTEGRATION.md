# Proposed Claude connection

Status — design only. QueryDeck has no assistant endpoint, pairing, client registration, token or database permission for Claude.

## First use case

Kevin asks Claude to prepare a query using information he chooses to provide. A local adapter delivers the SQL as a draft. Only Kevin sees the connection picker, reviews the query and chooses whether to execute it. QueryDeck never sends database information to a model.

## Boundary

1. Keep the feature off by default. If later approved, use a separate local MCP adapter over standard input and output. No network listener, cloud relay, shell execution or reuse of QueryDeck’s WebView IPC.
2. Start pairing from QueryDeck. Verify the local adapter identity and OS user, display the requesting client and requested operation, and require explicit approval for one short session. Use a one-use, memory-only capability on a private local channel. Reject replay, unrelated processes, expired sessions and concurrent pairings. No database secrets or saved profiles cross this channel.
3. Permit one operation, `propose_sql({text})`. Accept bounded UTF-8 text only, no file paths, URLs, connection identifiers, tool chains or other fields. Rate limit and cap the pending queue. Render text as untrusted SQL without interpreting commands. No metadata lookup or completion while unpaired or before the user accepts a draft.
4. Return a fixed delivery receipt independent of the database, application state and later decisions. No return path for SQL history, profile names, catalog, queries, screenshots, results, errors, execution status or timing. No assistant access to files, clipboard or logs. This design cannot constrain other independent desktop permissions the client might already have.
5. Require a human to accept each draft, choose the connection in QueryDeck, and review the entire text and current target even for SELECT. Never auto-run, auto-apply, auto-save, or bypass regular confirmations. SQL can cause side effects, including through functions. Prefer a separate least-privileged read-only database role, provisioned outside QueryDeck only after explicit authorization. No role is created here.
6. Keep a visible session indicator and a disconnect action. Revoke on disconnect, lock, expiry or process exit and discard unaccepted drafts. Local audit events contain only time, operation and user decision. Never log the text, results or secrets.

## Release gates

Test rejected or replayed requests, unexpected fields, lock and revocation races, untrusted SQL, stale targets and failure paths. Use disposable sentinel data to assert no schema, row values, engine errors or other database-dependent information appears in client responses or logs. Verify no network egress from the adapter and no execution before manual approval. Broader read access or automatic execution would require a new design and separate authorization.
