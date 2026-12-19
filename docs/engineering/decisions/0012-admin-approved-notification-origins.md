# 0012. Admin-approved notification origins

Accepted 2026-12-19

## Context

A shared sidecar can reach network services unavailable to a guest. Arbitrary notification URLs could expose those services or send to multiple recipients.

## Decision

Store exact HTTPS origins in `apprise_trusted_origins`. Normalize case, IDNs, default ports and a single trailing slash. Require canonical dotted IPv4 for IP entries. Reject wildcards, paths, credentials, queries, fragments and trailing dots. Compare literal origins without DNS resolution. The administrator controls trust in the server, its DNS and sidecar network access.

Each enabled self-hosted scheme retains the stored `admin_custom` kind. All roles need approval for Gotify and Mattermost. Only administrators may use unlisted Bark or ntfy servers. The registry constrains input to a single target. The server reconstructs the address and checks current approval during enrollment, selection and submission. Removal pauses delivery without deleting proof or the owner's selection, so re-approval resumes it.

## Consequences

Approved server names are visible during setup. Private providers require a trusted personal receiver. Google Chat and Prowl use fixed hosts. New providers grant no login capability and Bark sign-in stays administrator-only. No migration or arbitrary webhook support is needed.
