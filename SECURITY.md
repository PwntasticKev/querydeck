# Security

Report vulnerabilities privately through the repository's Security tab ("Report a vulnerability"). Do not open a public issue.

## How releases are protected

- Changes reach `main` only through pull requests that pass CI. Pull requests from anyone other than the owner need the owner's approval.
- Release builds run only from `main`. Signing secrets live in the `release` environment, which only `main` can use. Workflows from outside contributors need approval before they run.
- macOS releases are signed with a Developer ID and notarized by Apple. Before installing a downloaded update, the app checks that it is signed by the same Developer ID team, has the same bundle identifier, supports this Mac's architecture and is a newer version. A tampered or downgraded build is refused.
- The app only downloads from fixed `github.com/PwntasticKev/querydeck` release URLs over HTTPS. The update check sends no connection, query or usage data.
