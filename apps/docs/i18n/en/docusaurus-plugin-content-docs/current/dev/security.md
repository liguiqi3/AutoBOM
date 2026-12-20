---
title: Security design
description: Sign-in and sessions, protection against cross-site request forgery, two-factor authentication, single sign-on, open API keys, the permission model and the admin gate, SSRF protection for outbound requests, handling of credentials and audit snapshots, security headers, and how each of them is verified
sidebar_position: 5.8
---

This page brings the security design spread across the codebase into one place, with the code locations and the verification of each part, for review before a deployment and for self-checks when something changes. The details of permission points, roles and data scope are in [Permissions, access control and auditing](/dev/access-control), backtracking protection for regular expressions in [Regex safety](/dev/regex-safety), and the disclosure process in [Security policy](/contribute/security).

## Sign-in and sessions {#sessions}

- Passwords are at least 8 characters and stored as hashes. A wrong password and a non-existent account get the same response.
- **Sessions live on the server** (`users_sessions`, one `sid` per session); the issued token is signed with `payload.secret` and must carry the session identifier, and the server checks that the session behind the `sid` still exists — so logging out, revoking one session and forcing a sign-out everywhere take effect immediately.
- The session cookie is `HttpOnly; SameSite=Lax`, plus `Secure` in production; 8 hours by default, 30 days with "Remember me".
- The login endpoint is rate limited per IP (60 per minute); after 5 wrong passwords in a row the account is also temporarily locked for 10 minutes (this comes with Payload and lives in `users.lock_until`; while locked the response is `429` with `Retry-After`); a disabled, locked or unverified account is rejected and audited.
- **Sign-in does not tell whether an address is registered**: an email address that has no account keeps its failures and its lock in the rate limit store with the same rules Payload applies to accounts (`modules/identity/services/loginEnumerationGuard.ts`: locked for 10 minutes from the 5th wrong password, not extended while locked, counting restarts after the lock; failures are kept for 24 hours, while Payload keeps them without a time limit, so failures more than a day apart do not add up) and gets the same password hash work (Payload skips it when it finds no account); the login endpoint handles both cases in one place and lowercases the address first. The counters are counters with an expiry (`incrementTimedCounter` in `lib/security/rateLimit.ts`; the expiry starts at the first increment and is not aligned to the clock).
- **There is only one way in**: the login hook of the users collection (`guardLoginEntry`) only honours the internal marker passed by the app's own login endpoint (`LOGIN_ROUTE_CONTEXT`), so the `POST /api/users/login` endpoint that comes with Payload returns `404`. That endpoint did not check the second factor after issuing the session, so up to v1.0.0 an account with two-factor authentication could sign in with email and password alone (measured in production mode on 2026-12-06).
- **The default password published in the documentation is for your own machine only** (`lib/auth/defaultAdmin.ts`): in production (`NODE_ENV=production`), unless it is allowed explicitly (`AUTOBOM_ALLOW_DEFAULT_PASSWORD=true`), the login endpoint refuses that password for every account. It does not look the account up and does not check the password; it writes a "Blocked sign-in" audit entry and never records the password. The endpoints that set a password refuse it as well: the operation hook of the users collection refuses creating and changing (the plain password is only visible when the operation starts), and the password reset endpoint refuses it itself (that Payload step does not run the change hooks of the collection). Without `AUTOBOM_ADMIN_PASSWORD`, `pnpm seed:dev` does not use it to create the administrator in production either, and it no longer resets the password of an existing administrator back to the default.
- **A published trial account is not locked out by wrong passwords** (`isPublicDemoAccount`): when the deployment sets `AUTOBOM_DEMO_PUBLIC=true`, the login endpoint clears the lock on the trial account before checking the password (`clearLoginLock`; that write is not audited). Rate limiting by source address still applies.
- **When a code channel cannot be used, the entry points hide themselves** (`codeChannelUsable` in `lib/messaging`): without a working email service, sign-up and password recovery are closed; without a working SMS service, SMS code sign-in is closed. The corresponding endpoints return `503` with a `code` (`email_unavailable` / `sms_unavailable`). What this looks like on the pages is described in [Code entry points follow the services](/deploy/production#code-channels).

## Cross-site request forgery (CSRF) {#csrf}

The login state travels in a cookie, so **a request that carries a cookie is treated as logged in only when it comes from a trusted origin**: when an `Origin` header is present it must equal the configured `PAYLOAD_SERVER_URL` (the list of trusted origins for cross-site requests is generated from it); without an `Origin` (for example a same-origin GET navigation made by the browser) the `Sec-Fetch-Site` header decides, and only `same-origin` / `none` count as trusted. The browser sends these headers by itself and pages need no extra handling; scripts and external systems either send `Origin` and the same-site marker or switch to the session token in an `Authorization` header (see [Authentication endpoints](/api/auth#api-clients)).

`PAYLOAD_SERVER_URL` must be configured in production: without it cross-site requests are held off by the cookie's `SameSite` alone, and the startup log carries a warning.

## Two-factor authentication {#two-factor}

Time-based one-time passwords (`lib/security/totp.ts`): HMAC-SHA1, 6 digits, 30-second step, one step of clock skew tolerated on each side.

- The secret is encrypted with the application key (`PAYLOAD_SECRET`) and stored on the account; the 8 backup codes are stored as hashes and each can be used once.
- Enabling takes two steps: generate a secret (which also invalidates the previous secret and backup codes), then confirm with the code from the authenticator. Disabling your own requires a valid code; an account with the "Users: manage" permission point may disable it for somebody else, recorded in the audit as a forced disable.
- Once enabled, password login takes one more step: without `totpCode` the response is `401` with `requires2FA: true`, and the session just issued is deleted. A TOTP code or a backup code both work.
- **It applies to password login and SMS code login** (`app/api/auth/login/route.ts`, `app/api/auth/login-code/route.ts`): after the SMS code is validated, SMS login also asks for an authenticator code or a backup code, using a single-use 5-minute token issued by the first step (`lib/auth/pending2fa.ts`); single sign-on leaves the check to the identity provider. Up to v1.0.0 the SMS code login did not check the authenticator code. The endpoints around verification codes also have a lockout and rate limits: 5 wrong codes per 10 minutes for the same target and purpose locks that target; 10 authenticator code attempts per account and login path in 5 minutes (`verifyLoginSecondFactor`; the two paths count separately); a correct password whose authenticator code then fails is not a login, so no login audit entry and no last sign-in time; sending codes, registration, password recovery and SMS code login are counted per source IP (`AUTH_RATE_LIMITS` in `lib/security/rateLimit.ts`, `lib/auth/verificationCode.ts`).

## Single sign-on (OIDC) {#oidc}

- Credentials are read from environment variables only (`OIDC_*`, see [Configuration](/dev/configuration#oidc)); never stored in the database or in a config file.
- Authorization Code + PKCE (S256); the `state` is signed with HMAC-SHA256 and kept in a 10-minute cookie (`autobom-oidc-state`), cleared after use, and additionally marked as consumed in process memory, so a replay is always refused — the callback first checks the cookie's signature and the `state` parameter, and only then records the consumption. The cookie's Path is limited to `/api/auth/oidc`, with the same attributes as the session cookie (HttpOnly, SameSite=Lax, Secure in production).
- **The ID token's signature is always verified** (`lib/security/idToken.ts`, `oidcJwks.ts`, `oidcDiscovery.ts`): the endpoints come from the issuer's discovery document `<issuer>/.well-known/openid-configuration` (5-second timeout, the `issuer` in the document must match the configuration, cached in process for 1 hour), and explicit environment variables take precedence. The JWKS is cached for 15 minutes (honoring `Cache-Control: max-age`, clamped to 5–60 minutes) and re-fetched once on an unknown `kid`; keys that carry private material never become candidates. The ID token must be a three-part compact JWS, its `alg` must be on the allow-list (RS256 / PS256 / ES256 by default; `OIDC_ID_TOKEN_ALGS` can only narrow it; `none` and `HS*` are never accepted), a `crit` header is refused; the claims are checked for `iss`, `aud` (must include `client_id`; several audiences require an `azp` equal to it), `exp`, `iat` / `nbf` (60-second clock skew), `nonce` and `sub`.
- **Fail closed**: when the JWKS cannot be fetched, the signature check fails, the token endpoint fails, or the `sub` returned by userinfo does not match the ID token, sign-in is refused. The caller only sees the generic message "Enterprise single sign-on is temporarily unavailable. Contact an administrator." (HTTP 503, error code `oidc_unavailable`, with a tracking ID); the concrete reason goes to the server log only (reason category + tracking ID, no tokens, assertions or email addresses). The endpoints and the JWKS are resolved before the sign-in even starts: an incomplete configuration is stopped at the first step instead of sending the user through the provider login and bouncing them afterwards.
- **https only**: every URL involved — discovery, authorization, token, JWKS, userinfo — must use https; http on a loopback address is allowed outside production only (the fake provider of the test suite listens on `127.0.0.1`).
- **Email ownership**: only an address the provider confirms as verified (`email_verified` true, or the operator explicitly switching on `OIDC_TRUST_EMAIL=true`) may link an existing account — there is no exception switch. Creating a new account with an unverified address requires both `OIDC_AUTO_PROVISION` and `OIDC_ALLOW_UNVERIFIED_EMAIL_PROVISION`; when an account with the same address already exists none is created, and the created account is not marked as email-verified. When the ID token lacks `email` or `email_verified`, the access token is used to ask userinfo (its `sub` must match the ID token's); failing to fetch it only means no email address, and no assertion is loosened. The few rejection messages (address not verified, no usable address returned, not registered yet) are the same for "has an account but unlinked" and "no account", so they do not reveal whether the address is registered.
- Readiness check: `GET /api/auth/oidc/status` returns `ready` with a reason category `readyReason` (`not_configured` / `config_invalid` / `insecure_endpoint` / `keys_unavailable`) and no URLs or secrets; showing the sign-in button based on `ready` is not wired up yet — the button currently only looks at whether the three credentials are set. The login and callback endpoints are each rate-limited (60 per minute, per source IP).
- The identity maps to a local account: an exact hit on `users.oidc_subject` first (the stored format `${iss}|${sub}` with a trailing-slash-normalized `iss` — unchanged, existing links keep working), then by email address, but only when the address is verified (the linking writes an "update" audit entry); automatic provisioning is audited as "create" by the hook of the users collection. A disabled account is rejected and audited as `login_blocked`.

## Open API keys {#api-keys}

- A key is shown once; the database holds only the prefix and a SHA-256 hash, compared with a constant-time function.
- The scopes decide which endpoints a key may call, and the bound account must also have the matching permission points (intersected); the customer scope of the key and that of the account are intersected — **narrowing only, never widening**.
- Each key has its own per-minute rate limit and may have a daily conversion quota; usage together with "denied" and "rate limited" is recorded per key — a leaked key shows up in its usage, and revoking it takes effect at once.

The implementation is in [Open API gateway](/dev/open-api).

## Permissions and the admin gate {#authorization}

- The set of permission points is defined in one place only (`lib/access/permissions.ts`); the access policy is the permission check plus the data scope on the role (all data / assigned customers / own records).
- **A Local API call without an explicit `overrideAccess: false` performs no access check** — pages, routes and scripts must pass `user` and turn `overrideAccess` off when reading data; the architecture guard and code reviews both watch this.
- A route that writes accounts must pass `user`, otherwise a limited administrator can create a system administrator. Roles and accounts have their own set of guards (`modules/identity/services/roleGuards.ts`, shared by the admin forms and the APIs): the code and the "built-in" flag of a role cannot change after creation; the system administrator role cannot be weakened or disabled; built-in roles and roles still used by an account cannot be deleted; an account that is not a system administrator cannot grant more permissions or a wider data scope than it has itself, neither on a role nor when assigning a role; only a system administrator may assign the system administrator role or change or delete the account of one; and nobody can change their own role or account status.
- The single entry to the admin panel is `src/proxy.ts`: a request for `/admin/…` without a session goes to the workbench login page with the original address attached and returns there after signing in; only creating the first user and recovering a password are public.
- Rejections name the permission point ("The current account does not have the '…' permission"); a resource you may not access returns 404 and does not reveal whether it exists.

## SSRF protection for outbound requests {#ssrf}

- **Outbound webhooks** (`validateWebhookUrl`): the URL must be `https://` (`mock://` is allowed for offline drills) and must not be a private or loopback address (`localhost`, loopback, `10.*`, `172.16–31.*`, `192.168.*`, `169.254.*`, `*.local` and so on). When really needed, the environment variables `WEBHOOK_ALLOW_HTTP` and `WEBHOOK_ALLOW_PRIVATE_URLS` lift this — for debugging inside a private network only.
- **The base URL of an external connection** (Odoo / Jira / Confluence) is configured by administrators: creating and changing a connection both need the "Roles: manage" permission point.
- **The inbound Jira webhook**: the signature is verified only when `JIRA_WEBHOOK_SECRET` is set (HMAC-SHA256 or the token); on an installation reachable from the internet it must be set, otherwise nothing is verified. There is no timestamp or replay protection; the processing is idempotent.

## Credentials and sensitive data {#secrets}

- Credentials such as passwords, tokens and API keys **never enter the database or a JSON config**: an external connection stores only the name of an environment variable; the passwords of email and SMS are read from environment variables only; so are the single sign-on credentials.
- The exception is the signing secret of an outbound webhook: it is part of the subscription and lives in the database, but the field is write-only (neither the API nor the admin panel reads it back).
- Audit snapshots are sanitised before they are written (`sanitizeAuditSnapshot`); password fields never enter an audit.
- The records of unexpected API errors (the `request-errors` collection, see [Observability](/dev/observability#request-errors)) take only the method, the path (without the query string), the status code, the error name / message / code / stack, the signed-in account and the app version; the request body, query string and headers are not taken. Message and stack pass through `redactSecrets` before they are stored (passwords in connection strings, `password=` style key-value pairs, `Authorization` headers and Bearer tokens) and are clipped; when redaction fails the record is not stored and only reaches the server log. The records can be read only with the "Open the admin panel" permission point and are kept for 90 days.
- The manifest of a backup holds only checksums and row counts; the database password is never written to a file.
- Credentials stay out of the repository as well: environment files, private keys and certificates, login credential files, captures and browser sessions, database dumps and backup archives are all listed in `.gitignore`; before every commit the `pre-commit` hook (`scripts/secrets-check.mjs`) checks the staged changes, and CI runs the same rules over every tracked file (`pnpm secrets:check`). This is a tripwire, not a guarantee: a secret that does not look like one is not caught, and real customer and person names are not part of the rules — look once more yourself before committing. Files that go into the public repository, commit messages and release notes never carry secrets, real accounts or the other projects on the server.
- Exported CSV files (usage) prefix a single quote to text starting with `=`, `+`, `-` or `@`, so a spreadsheet does not run it as a formula.
- Validation at startup: a `PAYLOAD_SECRET` shorter than 16 characters warns; a scrape token shorter than 16 characters is treated as not configured; an email / SMS provider still set to mock in production warns.

## Uploads and parsing {#uploads}

- File types follow an extension whitelist (BOMs accept `.xlsx` and `.xlsm` only), with a 50 MB size limit (`BOM_UPLOAD_MAX_BYTES`); parsing happens inside the importers as pure functions, and no macro of a workbook is ever executed.
- JSON bodies of the open API have a size limit (`readJsonBody`) and row limits (500 synchronous, 10,000 asynchronous).
- Regex operators pass basic constraints and a backtracking measurement before they are saved; a timeout terminates the thread (see [Regex safety](/dev/regex-safety)).

## Database {#database}

- The schema is created and upgraded through migrations only; pushing the schema from the config happens only when the connection string points at a throwaway database whose name ends in `_push` — the development and production databases are never altered by a push.
- Payload by default creates an empty database when it finds none; this project switched that off: a wrong connection string fails at startup instead of looking like "all the data is gone".
- Cleanups always follow "select the IDs first, open a transaction, then delete by ID": a wrong column name inside a subquery of a DELETE can turn it into a full-table delete.

## Security headers {#headers}

The application sets four headers on every response (`next.config.ts`): `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: strict-origin-when-cross-origin` and `Permissions-Policy: camera=(), microphone=(), geolocation=()`. HSTS and a content security policy are left to the reverse proxy (see [Production · Reverse proxy](/deploy/production#reverse-proxy)). The only path-level exception is the embeddable solder viewer page `/embed/solder/…`: it must be iframe-able across origins, so this path sets `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex` and `Content-Security-Policy: frame-ancestors *` instead (browsers that support CSP judge by frame-ancestors, overriding `X-Frame-Options`, which itself cannot be removed) — the path-level rule sits after the site-wide one, and a header named by both takes the path-level value.

## How it is verified {#verification}

| Area | Verification |
| --- | --- |
| Permissions | Integration tests open pages by URL role by role and call the endpoints by permission point, one allowed and one denied case each; the permission points of self-built roles are aligned with the built-in roles. **Permission acceptance has to open pages by URL per role — a passing REST call does not count** |
| Changes to a guard | Reverse verification: break the guard on purpose in one place and confirm a test fails; breaking things is only allowed on a throwaway copy (the system administrator role of the development database was once weakened by accident) |
| Open API | The authentication matrix (401 / 403 / 200), scopes, customer scope, quota and rate limit; end-to-end calls with both SDKs against the running app |
| Two-factor authentication and single sign-on | Integration and end-to-end tests cover enabling, the second step of signing in, disabling and the redirect back; the single sign-on flow runs against a stand-in identity provider |
| Default password, lockout exemption of the trial account and code entry points | Integration tests switch the environment variables to production and verify each rule (`tests/int/launchAccountGuards.int.spec.ts`); end-to-end tests run once more against production mode with the code channels switched off (`tests/e2e/launchGuards.e2e.spec.ts`, with `E2E_CHANNELS_OFF=1`) |
| Outbound webhooks | Signature, private and `http` addresses rejected, timeout and retries, the claim on replay |
| Dependencies | `pnpm audit`; dependency upgrades follow "read the release notes → upgrade and audit → regenerate the types → write the migration by hand and rehearse it" |

## Related pages {#next}

- [Permissions, access control and auditing](/dev/access-control)
- [Regex safety](/dev/regex-safety)
- [Open API gateway](/dev/open-api)
- [Production environment](/deploy/production)
- [Security policy](/contribute/security)
