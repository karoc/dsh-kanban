# Security and public-repository policy

This repository is public. Every commit, README, skill file, npm tarball, issue, PR, comment, and release archive is visible to everyone.

## Never publish

- Real usernames, home directories, worktree paths, drive roots, hostnames, or PIDs.
- Internal workspace names, board content, agent notes, audits, or operator runbooks.
- Tokens, cookies, passwords, private keys, customer data, prompts, transcripts, or logs.
- Internal URLs, private endpoints, or credential-bearing query strings.

Use synthetic placeholders such as /home/user, C:\Users\alice, and example.invalid.

## Before every commit

1. Review the staged diff for local paths and private names.
2. Inspect the packed npm tarball, not only the source tree.
3. Never use git add -f for ignored local records.

Deleting a file from the current branch does not remove it from git history, PR refs, comments, release archives, or caches. If a leak occurs, stop publishing, rotate any credential, and purge or recreate the public surface.
