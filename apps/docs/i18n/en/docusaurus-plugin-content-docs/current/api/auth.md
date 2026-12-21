---
title: Authentication APIs
description: Request parameters, responses and errors for registration, verification codes, password and SMS login, two-factor authentication, single sign-on, active sessions, notification language, password recovery and reset, and logout
sidebar_position: 2
---

Except for the ones marked "requires login", the authentication APIs use `POST`, take a JSON request body and do not require login. On failure they return `422` (input or business validation), or `401` or `404`; a few situations return `403`, `429` or `503`, described in each section.

## Register {#register}

`POST /api/auth/register`

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `email` | string | Yes | Email address; must be unique |
| `password` | string | Yes | At least 8 characters |
| `confirmPassword` | string | Yes | Must be the same as `password` |
| `agreeTerms` | boolean | Yes | Must be `true` |
| `username` | string | No | |
| `phone` | string | No | Mainland China mobile number `1[3-9]\d{9}` |
| `inviteCode` | string | No | Reserved |

```json
{ "success": true, "userId": "…", "verificationRequired": true, "emailDelivered": true }
```

A new account has the role of regular user and the status "pending verification". When the email provider is mock (the repository default, see [Email and SMS](/deploy/messaging)), `emailDelivered` is `false` and the response contains `devCode`. With a real provider the code only appears in the email, and `devCode` is never returned.

When self-registration is turned off in the system settings, the endpoint returns `403`. When the email channel cannot be used (no email service is configured and codes are not returned either; see [Code entry points follow the services](/deploy/production#code-channels)), it returns `503` with `code: "email_unavailable"` and a reason, and no account is created.

## Send a verification code {#send-code}

`POST /api/auth/send-code`

| Field | Type | Description |
| --- | --- | --- |
| `channel` | `"email"` \| `"sms"` | Delivery channel |
| `target` | string | Email address or phone number; the format is checked against the channel (the SMS channel requires a mainland China mobile number, the email channel requires an email address), otherwise `422` |
| `purpose` | `"register"` \| `"login"` \| `"reset-password"` \| `"verify"` | Purpose; it determines the validity period and the allowed frequency |

It returns `{ "channel": "email" }`. When the SMS provider is mock, `devCode` is included (not in production). A code issued by the app can be used for 10 minutes by default (`code.ttlSeconds`); the validity of an SMS code on the service side is set separately by `sms.codeSeconds` (5 minutes by default).

Sending is limited in two ways, and going over either returns `429` with `Retry-After`: 30 per 10 minutes per source IP, and 5 per 10 minutes per target (the same email address or phone number for the same channel and purpose). The SMS branch of the password recovery endpoint shares the latter quota with `sms` + `reset-password` here.

When the channel cannot be used (the corresponding service is not configured and codes are not returned either), the endpoint returns `503` with a `code` (`sms_unavailable` for SMS, `email_unavailable` for email) and a reason, and it does not use up the sending quotas above.

## Validate a verification code {#verify-code}

`POST /api/auth/verify-code`: the input is the same as for `send-code`, plus the 6-digit `code`. Once validated, the code is marked as consumed, so **each code can be used only once**. A `422` response means that the code is invalid or has expired; `429` means that too many wrong codes were entered for this target (see "Lockout and rate limits" below).

## Verify an email address {#verify-email}

`POST /api/auth/verify-email`

| Field | Description |
| --- | --- |
| `email` | Email address |
| `code` | 6-digit verification code |

If the account is already verified, it returns `{ "alreadyVerified": true }`; otherwise it returns `{ "verified": true }` and sets the account to "active".

## Password login {#login}

`POST /api/auth/login`

| Field | Type | Description |
| --- | --- | --- |
| `identifier` | string | Email address or phone number |
| `password` | string | |
| `rememberMe` | boolean | When it is `true`, the session lasts 30 days; otherwise 8 hours |
| `totpCode` | string | Required when the account has two-factor authentication: a 6-digit code or one backup code |

```json
{ "success": true, "user": { "id": "…", "email": "…", "roleCode": "user", "permissions": ["bom.import", "…"] }, "redirectTo": "/dashboard" }
```

The session token is in the response header `Set-Cookie: payload-token=…`; later requests send it automatically.

| Status code | Reason |
| --- | --- |
| `401` | The email address or password is wrong (a non-existent account gets the same response; the two are not distinguished) |
| `401` | The account has two-factor authentication and no `totpCode` was sent, or the code was wrong: the body carries `requires2FA: true`; repeat the request with the same password and add `totpCode` |
| `403` | The account is disabled or locked, or the email address has not been verified yet |
| `403` | Signing in with the default password published in the documentation while this deployment does not allow it (only in production). No account lookup and no password check: an email address without an account gets the same response. The reason and how the administrator should change the password are in `message` |
| `422` | Logging in with a phone number that is not linked to an email address |
| `429` | The account is temporarily locked after wrong passwords, or too many authenticator codes were tried (see [Lockout and rate limits](#code-limits)); the response carries `Retry-After` |

Successful logins, failed logins and blocked attempts all write an audit log entry (the account is recorded, the password is not). A failed second factor is recorded separately as `login_2fa_failed`.

After 5 wrong passwords in a row the account is temporarily locked for 10 minutes. While it is locked even the right password gets `429`, and `Retry-After` says how many seconds are left; further attempts during the lock do not extend it. On an account with two-factor authentication a correct password whose authenticator code then fails is not a login: no login audit entry is written and the last sign-in time is not touched. An email address that has no account is answered the same way: after the same 5 wrong passwords it also gets `429` and waits the same time, with the same message, status code, wait time and response time (it gets the same password hash work), so the login endpoint does not tell whether an address is registered.

There is one exception: when the deployment publishes the trial account (`AUTOBOM_DEMO_PUBLIC=true`, see [Live demo](/deploy/production#demo)), that account is not locked out by wrong passwords, and signing in with the correct password always works.

:::note There is only one way in
Password sign-in only goes through `POST /api/auth/login`. The `POST /api/users/login` endpoint that comes with Payload does not sign anybody in (it returns `404`): it did not check the second factor after issuing the session, so up to v1.0.0 an account with two-factor authentication could sign in with email and password alone. Scripts sign in through this endpoint, see [Calling the APIs from scripts or other systems](#api-clients).
:::

## Calling the APIs from scripts or other systems {#api-clients}

The login state is carried by a cookie, and **a request that carries a cookie is treated as logged in only when it comes from a trusted origin** (protection against cross-site request forgery; it takes effect once `PAYLOAD_SERVER_URL` is configured). The browser sends the origin information automatically with its requests, so nothing inside the pages needs extra handling:

| Request | What the browser sends | Result |
| --- | --- | --- |
| Submitting a form or making a `fetch` write request from a page | `Origin` (equal to the site address) | Logged in |
| A `fetch` read, clicking a link or opening in a new tab from a page | `Sec-Fetch-Site: same-origin` or `none` | Logged in |
| A request sent from another website | `Origin` is someone else's address | Not logged in |

When you write your own script, use a tool such as curl or Postman, or call the APIs from another system, the request does not carry these headers, so **it is treated as not logged in**: pages redirect to the login page, and the APIs return `401`. Choose one of the following two approaches:

- **Send the origin**: add `Origin: <public address of the app>` to the request headers, for example `Origin: https://autobom.example.com`.
- **Use the token header instead** (recommended): the value in `Set-Cookie: payload-token=…` of the login response is the session token; put it in the `Authorization` header. This does not depend on cookies and is not subject to the origin restriction:

  ```bash
  TOKEN=…   # The payload-token value from Set-Cookie
  curl -H "Authorization: JWT $TOKEN" https://autobom.example.com/api/users/me
  ```

The token becomes invalid immediately after you log out; a session lasts 8 hours by default, or 30 days if you select "Remember me" at login.

## SMS code login {#login-code}

Call `send-code` first (`channel: "sms"`, `purpose: "login"`), then call:

`POST /api/auth/login-code`

Accounts without two-factor authentication sign in in one request:

| Field | Description |
| --- | --- |
| `phone` | Phone number |
| `code` | 6-digit verification code |
| `totpCode` | Optional. When the account has two-factor authentication, the 6-digit authenticator code or a backup code can be sent right away and the sign-in completes in one request |

When the account has two-factor authentication and the request carries no `totpCode`, the endpoint returns `401` with `{ "requires2FA": true, "pendingToken": "…", "message": "…" }`: the SMS code has been validated and consumed, and the second step only needs the `pendingToken` and an authenticator code:

| Field | Description |
| --- | --- |
| `pendingToken` | The value returned by the first step. Valid for 5 minutes, only for the second step of this sign-in, and void once a sign-in has succeeded with it |
| `totpCode` | 6-digit authenticator code or backup code |

A wrong authenticator code returns `401` (still with `requires2FA: true`); the `pendingToken` stays valid and can be retried. An account can try at most 10 authenticator codes in 5 minutes on this path, after which the endpoint returns `429`. An expired or tampered token, or an account whose two-factor authentication was switched off in between, returns `401`, and the sign-in has to start again from the first step. The login page switches between the steps by itself: after the SMS code the authenticator code field appears, the phone number becomes read-only and the SMS code field is hidden.

It returns `{ "success": true, "user": { "id": "…", "email": "…" } }` and a `Set-Cookie` header. Logging in does not affect the sessions of that account on other devices.

When the SMS channel cannot be used (no SMS service is configured), the first step with `phone` returns `503` with `code: "sms_unavailable"` and a reason.

:::note Both login paths honour two-factor authentication
When an account has two-factor authentication, password login and SMS code login both ask for an authenticator code or a backup code (single sign-on is the identity provider's business). Up to v1.0.0 the SMS code login did not look at two-factor authentication, so an account with two-factor authentication whose phone number is registered kept a login path that asked for no authenticator code.
:::

## Lockout and rate limits {#code-limits}

Neither a 6-digit verification code nor an authenticator code withstands unlimited guesses, so the endpoints around signing in keep counts, and going over a limit returns `429` with `Retry-After`:

| What is counted | Limit | Where it applies |
| --- | --- | --- |
| Wrong verification codes | 5 per 10 minutes for the same target and purpose | Every endpoint that checks a code (login, password reset, code validation). Only wrong attempts count; from the sixth attempt on even the right code is refused until that 10-minute window is over. Wrong attempts do not consume the code |
| Wrong authenticator codes | 10 per 5 minutes per account and login path | The second step of password login and of SMS code login; the two paths count separately |
| Wrong passwords | 5 in a row on the same account locks it for 10 minutes | Password login. While it is locked even the right password gets `429` and the password is no longer checked. An email address that has no account is answered the same way (after the same 5 wrong passwords it also gets `429`), so the status code, message, wait time and response time do not tell whether an address is registered |
| Requests | Per source IP: sending codes 30 per 10 minutes; registration 20 per 10 minutes; password recovery 10 per 10 minutes; SMS code login, password reset and code validation 60 per minute; password login 60 per minute (always had it); single sign-on 60 per minute each for the login and the callback endpoint | Each endpoint |

The source IP is taken from `X-Forwarded-For` or `X-Real-Ip` written by the reverse proxy; when the app is exposed directly with no proxy in front, every request lands in the same count. Counts live in Redis first (shared by several instances) and fall back to an in-process count when Redis is unavailable.

## Two-factor authentication {#two-factor}

Time-based one-time passwords (TOTP; any authenticator app works). All three endpoints require login and act on the current account (except an administrator disabling it for somebody else).

| Endpoint | Input | Returns |
| --- | --- | --- |
| `POST /api/auth/2fa/setup` | none | `{ secret, otpauthUri, backupCodes }`: the secret, an `otpauth://` URL to render as a QR code, and 8 backup codes |
| `POST /api/auth/2fa/enable` | `code` (6 to 16 characters) | `{ totpEnabled: true }` |
| `POST /api/auth/2fa/disable` | `code` (required when disabling your own); `userId` (when an administrator disables it for somebody else) | `{ totpEnabled: false }` |

- `setup` generates a new secret and new backup codes and sets the account back to "not enabled": **every call invalidates the previous secret and backup codes**. The backup codes appear only in this one response, and each can be used once.
- `enable` confirms with the current 6-digit code from the authenticator that the secret was entered; a wrong code returns `400`, and calling it before `setup` returns `400`.
- `disable`: disabling your own requires a valid code or backup code (`400` when it is wrong); an account with the "Users: manage" permission point may pass `userId` to disable it for somebody else without a code, recorded in the audit as a forced disable (`forcedByAdmin`).
- Enabling and disabling are audited (`enable_2fa` / `disable_2fa`). Once enabled, logging in takes one more step — see [Password login](#login).

## Single sign-on (OIDC) {#oidc}

Switched on by environment variables (which ones to set: [Configuration · Single sign-on](/dev/configuration#oidc)). This is a redirect flow for browsers, not something scripts call:

| Endpoint | Description |
| --- | --- |
| `GET /api/auth/oidc/status` | No login required. Returns `{ enabled, ready, readyReason?, providerName, loginUrl }`: `enabled` says whether the three credentials are set, `ready` says whether the configuration is complete (the JWKS for signature verification is reachable, the endpoints to be used satisfy the https policy, the list of allowed signing algorithms is not empty); when it is not, a reason category `readyReason` is included (`not_configured` / `config_invalid` / `insecure_endpoint` / `keys_unavailable`). No URL or secret is exposed. Showing the sign-in button based on `ready` is not wired up yet: the button currently only looks at `enabled` |
| `GET /api/auth/oidc/login` | Starts the sign-in: first the endpoints and the JWKS needed for signature verification are resolved (an incomplete configuration is stopped here, instead of sending the user through the provider login and bouncing them afterwards), then the browser is redirected to the authorization endpoint of the identity provider (Authorization Code + PKCE). An optional query parameter `next` selects the page to return to afterwards. Returns `404` when not configured |
| `GET /api/auth/oidc/callback` | Where the identity provider sends the browser back: check the state (the signature and the `state` parameter must both be right before the state is recorded as consumed; a replay is always refused) → exchange the code (10-second timeout) → verify the ID token's signature against the JWKS and check the claims (`iss`, `aud`, `exp`, `nonce` and more) → when needed, fetch userinfo with the access token → map the identity to a local account by the rules below, issue a session and redirect to `next` or `/dashboard`. Every response of the callback clears the state cookie (cleared after use) |

How the identity maps to an account: first an exact match on the subject recorded on the account (`oidc_subject`; the stored format is unchanged), otherwise an existing account with the same email address — but only when the provider confirms that address (an `email_verified` of true, or the operator explicitly switching on `OIDC_TRUST_EMAIL=true`); when there is none, an account is created only with `OIDC_AUTO_PROVISION=true` (role taken from `OIDC_DEFAULT_ROLE`, usable only through single sign-on), and by default only with a verified address (to loosen that, see `OIDC_ALLOW_UNVERIFIED_EMAIL_PROVISION`). A disabled account is rejected and audited as `login_blocked`.

| Status code | Reason |
| --- | --- |
| `400` | The callback is missing the `code` or `state` parameter; the state fails verification or has expired (including a replay of the same sign-in). Start the sign-in again after receiving this |
| `403` | The account is deactivated, locked or not activated; the email address is not verified; no usable email address was returned; the account is not registered yet. "Has an account but unlinked" and "no account" get the same message, so it does not reveal whether the address has an account |
| `404` | Single sign-on not configured (login) or not enabled (callback) |
| `429` | The login and callback endpoints are each limited to 60 per minute per source IP; the response carries `Retry-After` |
| `503` | Single sign-on temporarily unavailable: the JWKS for signature verification cannot be fetched, the signature check fails, the token endpoint fails, the subject of userinfo does not match the ID token, and so on. The body carries `code: "oidc_unavailable"`, the generic message and a tracking ID (`requestId`); the concrete reason goes to the server log only (reason category + tracking ID, no tokens, assertions or email addresses) |

On failure the endpoints answer JSON instead of redirecting, and the rejection messages follow the language of the request. The three endpoints go through the unified error exit like every other one: an unexpected error is a `500` with a tracking ID (see [API overview › Status codes](/api/overview#status-codes)). The state is signed with HMAC-SHA256 and kept in a cookie valid for 10 minutes, and is checked again when the code is exchanged.

## Enterprise sign-in (providers configured in the admin panel) {#sso}

Besides the provider configured through environment variables (previous section), administrators can configure more providers in the "Enterprise SSO providers" collection of the admin panel (OIDC discovery, generic OAuth 2, OAuth 1.0a). These endpoints serve the sign-in page and the account security page; they share the auth rate limits (per source IP).

| Endpoint | Sign-in required | Description |
| --- | --- | --- |
| `GET /api/auth/sso/providers` | No | Public list for the sign-in page: enabled providers with `slug`, `name`, `nameEn` and `kind` only; the built-in provider comes first when configured. No endpoints or secrets are returned |
| `GET /api/auth/sso/{slug}/login` | No | Starts sign-in (optional `next` query parameter): `slug=oidc` forwards to the provider configured through environment variables; other providers redirect to their authorization endpoint (OAuth 2 uses PKCE, OAuth 1.0a fetches a request token first). Unknown or disabled providers return `404` |
| `GET /api/auth/sso/{slug}/callback` | No | Callback: verifies state (signature, provider match, single use; OAuth 1.0a also checks the request token) → exchanges the token → fetches user info → matches an existing external identity, links by configuration or provisions an account, then redirects to `next` or `/dashboard`. Protocol failures return `503` (`oidc_unavailable`) |
| `GET /api/auth/sso/{slug}/link` | Yes | A signed-in user starts linking this enterprise account; the flow returns to the account security page. `slug=oidc` does not support starting a link here (`400`) |
| `GET /api/auth/sso/identities` | Yes | The caller's linked external identities (provider name, linked at, last sign-in); other users' identities are not visible |
| `DELETE /api/auth/sso/identities/{id}` | Yes | Unlinks an identity; refused (`400`) when it is the only remaining way to sign in. Another user's identity and a missing ID return the same `404` |

How accounts are matched: an exact match on `sso_identities` by provider slug and external subject first; when none is found, the email is used to link an existing account only if the provider enables linking by email (or explicitly trusts email) and the email is verified; otherwise an account is provisioned when the provider enables automatic provisioning (its role is the provider's default role, and unverified emails are not marked verified). Refusal messages follow the request language.

## Active sessions {#sessions}

Every account's sessions are recorded on the server. The account security page and the account edit page in the admin panel use these endpoints to list and revoke them. A revoked token is invalid immediately.

| Endpoint | Requires | Description |
| --- | --- | --- |
| `GET /api/auth/sessions` | login | The active sessions of the current account: `{ sessions: [{ id, createdAt, expiresAt }] }`, newest first; expired ones are not listed |
| `DELETE /api/auth/sessions/{sid}` | login | Revokes one session of the current account. A session that does not exist or has expired returns `404`. Audited as `revoke_session` |
| `DELETE /api/auth/sessions` | login | Revokes every session of the current account (including the current one; you have to sign in again afterwards). Returns `{ targetUserId, revokedCount }`, audited as `force_logout_user` |
| `GET /api/admin/users/{id}/sessions` | login and the "Users: manage" permission point | The active sessions of a given account: `{ userId, sessions }` |
| `DELETE /api/admin/users/{id}/sessions` | login and the "Users: manage" permission point | Signs a given account out everywhere. Returns `{ targetUserId, revokedCount }` |

## Notification language {#notification-locale}

An account can record a notification language. Notification emails sent to the account are written in it (subject, body, dates and the link text); when none is set, the system default (Chinese) is used. Change it on the account security page or through this endpoint. The interface language is a separate setting (the language switch in the page header); the bell and the notifications page follow the interface language.

| Endpoint | Requires | Description |
| --- | --- | --- |
| `PATCH /api/auth/notification-locale` | login | Changes the notification language of the current account. Input `{ "locale": "en" }`, where the value is one of `zh`, `en`, `ja`, `fr`, `de`, `ko`; an empty string or `null` means "follow the system default". Returns `{ notificationLocale }`, which is `null` when none is set |

Only your own account can be changed. A `locale` outside the six languages returns `422`; without login the endpoint returns `401`. The change is not audited (it affects neither permissions nor data). Somebody with the "Users: manage" permission point can change it for other accounts on the account edit page in the admin panel, where every save is audited as usual.

## Profile, avatar and favorites {#account}

| Endpoint | Sign-in required | Description |
| --- | --- | --- |
| `PATCH /api/account/profile` | Yes | Changes the caller's display name, job title and organization (three whitelisted fields; an empty string clears the field; 40 / 80 / 120 character limits, `422` when exceeded). Writes only these three columns rather than the whole row; returns the four fields including `publicId` |
| `POST /api/account/avatar` | Yes | Uploads an avatar (multipart `file` field): PNG / JPEG / WebP, at most 512 KB of raw bytes (`413` when larger); the type is detected from the file header, the image is center-cropped to a 384×384 WebP master in object storage, and the previous file is removed on replacement |
| `DELETE /api/account/avatar` | Yes | Deletes the avatar; succeeds when there is none (idempotent) |
| `GET /api/account/avatar/{userId}` | Yes | Returns the avatar image of the given account (the `size` query parameter accepts 96 / 192 / 384, default 96, derived from the master); the URL carries a `v` version; `404` when there is no avatar |
| `GET /api/account/favorites` | Yes | The caller's favorites (`page` and `limit` query parameters, defaults 1 and 20, at most 100): each row carries a material snapshot (AB code, name, manufacturer, part number) and the favorited time; only the caller's own favorites |

## Recover a password {#forgot-password}

`POST /api/auth/forgot-password`, with the input `identifier` (email address or phone number).

- Email address: sends a reset link and returns `{ "channel": "email" }`. The token in the link is valid for 1 hour by default.
- Phone number: sends a 6-digit reset code and returns `{ "channel": "sms" }` (with `devCode` when the SMS provider is mock). The sending quota for a phone number is shared with `send-code` (5 per 10 minutes); going over it returns `429`.

When the corresponding channel cannot be used (no email or SMS service is configured), the endpoint returns `503` with a `code` (`email_unavailable` or `sms_unavailable`) and a reason.

## Reset a password {#reset-password}

`POST /api/auth/reset-password`, with one of the following:

| Method | Fields |
| --- | --- |
| Email link | `token`, `password` |
| Phone verification code | `phone`, `code`, `password` |

`password` must be at least 8 characters. It returns `{ "reset": true, "channel": "email" | "sms" }`. A wrong code returns `422`; too many wrong attempts return `429` (see [Lockout and rate limits](#code-limits)); setting the password to the default password published in the documentation while this deployment does not allow it returns `422` with a reason (only in production; the check comes before the code is consumed, so a refused attempt does not use up the code).

## Log out {#logout}

`POST /api/users/logout` (a built-in Payload endpoint; you must be logged in). The server deletes the current session record, the token used up to that point becomes invalid immediately, and a `logout` audit entry is written.
