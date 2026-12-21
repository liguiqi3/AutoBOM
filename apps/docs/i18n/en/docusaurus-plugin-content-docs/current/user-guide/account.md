---
title: Accounts and Sign-in
description: Signing in (password, SMS code, enterprise sign-in), two-factor authentication, self-service registration (email code, phone number, terms and invite code), profile and avatar, favorites, my BOMs, notification language, password reset, signing out, active sessions, how account status affects sign-in, and enterprise accounts, the security audit and API usage on the account security page
sidebar_position: 2
---

import { AppLink } from '@site/src/components/AppLink';

## Sign-in {#login}

Open the <AppLink to="/login">sign-in page</AppLink>. There are two ways to sign in:

| Method | What you need | Notes |
| --- | --- | --- |
| Password | Email or phone number + password | With "Remember me" ticked, the session is kept for 30 days; otherwise 8 hours |
| SMS code | Phone number + 6-digit verification code | An administrator must first register a phone number for the account. When the deployment has no working SMS service, the sign-in page does not offer this method |

When enterprise sign-in is configured, the sign-in page also offers one button per provider (for example "Sign in with ACME Pass"), see [Enterprise sign-in](#sso) below. For an account with two-factor authentication on, one more authenticator code is asked after the password, see [Two-factor authentication](#two-factor).

:::info When the SMS provider is mock
By default the repository connects to no SMS service (`sms.provider` is `mock` in `apps/web/config/messaging.json`): the code is not really sent, it is only recorded in the outbox and the log on the server, and outside production the API that issues a code returns it directly and the page shows it. This is only for intranet trials and automated testing. An outward-facing deployment must switch the provider to a real service and keep `ALIYUN_SMS_RETURN_VERIFY_CODE` at `false`. See [Email and SMS](/deploy/messaging). In production the code is not returned, which amounts to no SMS going out, so the sign-in page does not show the "SMS code" tab, and calling the API directly gets the message that the SMS service is not configured.
:::

When the password or verification code is wrong, the page shows a clear message. It does not reveal whether the account does not exist or the password is wrong. After 5 wrong passwords in a row the account is temporarily locked for 10 minutes: during that time even the right password is refused, and the page says that the account is temporarily locked and how long to wait. Sign in again after the lock, or use SMS code sign-in. An email address that has no account gets the same message after the same number of wrong passwords, so the page does not tell whether an address is registered.

There is one exception: on a deployment that publishes the trial account ([Live demo](/deploy/production#demo)), the trial account's password is printed on a page for everyone, and the account is not locked out by wrong passwords. Signing in with the correct password works even while the account is locked.

The default password published in this documentation (the one the initial administrator uses in the quickstart) is meant for your own machine only. A production deployment refuses to sign in with it, and the page says why and how the administrator should change the password. See [Production](/deploy/production#first-run).

## Self-service registration {#register}

When the deployment allows self-registration (see the switch at the end of this section), the <AppLink to="/register">registration page</AppLink> offers two paths:

**Email verification code** (shown by default):

1. Enter your email, a display name and a password (at least 8 characters, entered twice), and tick "I agree to the terms of service" (the full terms open from the form on the `/terms` page; the terms version and the time of acceptance are recorded when you tick it).
2. Click the button to send a code. The system sends an email with a 6-digit verification code in the current interface language.
3. Enter the code and finish the verification. The account changes from "Pending verification" to "Active". Repeated submissions while the code is valid are idempotent: submitting again for an already verified account only gets an "already verified" response.

**Phone number path** (this tab only appears when the deployment has a working SMS service): enter your phone number and receive an SMS code; the code is checked when the registration is submitted and the account becomes "Active" right away. An account created this way gets a placeholder email in the system (`<phone number>@sms.local`) — Payload requires a non-empty email on accounts, and signing in with the phone code still uses this account.

**Registration invite code**: when an administrator has set an invite code in the [system settings](/user-guide/admin#system-settings), it must be entered correctly to register (case-sensitive); without one the form has no such field at all.

Newly registered accounts are all **regular users** with no customer scope. An administrator must first assign customers to the account on the <AppLink to="/admin/collections/users">Users</AppLink> page before it can upload BOMs. To grant more permissions, an administrator adjusts the role in the same place.

Self-registration can be turned off in the [system settings](/user-guide/admin#system-settings): the registration page then only shows a short notice and a link to sign in, the registration API answers 403, and accounts are created by administrators only. The email tab hides itself when the deployment has no working email service (registration verifies the address by email), and the phone tab does not appear without a working SMS service. With both services missing and registration switched off, the registration API answers 503 with the message that the email service is not configured, and the entry points come back once the service is configured. See [Code entry points follow the services](/deploy/production#code-channels).

## Profile {#profile}

"Profile" in the account menu of the page header (<AppLink to="/account/profile">/account/profile</AppLink>) manages how you appear to others:

- **Avatar**: click "Choose an image" and pick a PNG, JPEG or WebP file (up to 512 KB), then "Upload avatar". The server checks the file header before accepting it, crops it to a centered square and builds a 384-pixel WebP master; the square preview on the page shows exactly how it will be cropped. The interface and pages fetch 96 / 192 / 384 sizes as needed. After a change the avatar in the page header and in comments updates right away (the address carries a version number, so caches do not serve the old one); "Delete avatar" removes the stored file and its record together and returns you to the default initial circle.
- **Display name**: once set, it shows in the account area of the page header and in the account menu instead of the email (up to 40 characters, duplicates allowed).
- **Job title** and **organization**: optional, up to 80 and 120 characters.
- **User ID**: a fixed identifier generated when the account was created (a `U` followed by 8 characters), unique and immutable. Share this instead of your email when you want somebody to find your profile — neither the avatar address nor the page header shows your email. "Copy" next to it copies the ID to the clipboard.

Email and phone are read-only on this page: ask an administrator to change the phone number, and change the password and two-factor settings on [account security](#two-factor). The page header refreshes right after saving.

## My favorites {#favorites}

The material search list and the header of a material's detail page both have a star button: click "Favorite", click again to remove the favorite. Favorites are private to your account, one row per account and material; tapping the same star repeatedly never errors.

"My favorites" in the "Account" group of the sidebar (<AppLink to="/account/favorites">/account/favorites</AppLink>) lists the materials you favorited: material code, name, manufacturer, part number and the time you favorited them; every row links to the material detail. Favorites only affect this list, not the materials themselves; deleting your account deletes your favorites, and deleting a material removes it from everybody's list.

## My BOMs {#my-boms}

"My BOMs" in the "Account" group of the sidebar (<AppLink to="/account/my-boms">/account/my-boms</AppLink>) has two tabs:

- **Uploaded by me**: BOMs whose uploader is you.
- **Reviewed by me**: BOMs where you recorded a review decision on the review workbench (one row per BOM, with the most recent review time).

Both tabs are filtered by your [data scope](/dev/access-control#data-scope): customers and BOMs outside it do not appear. Columns: customer, rows, status and updated at; "Reviewed by me" adds the version label and the last reviewed time. Rows link to the BOM detail.

## Password reset {#forgot}

On the <AppLink to="/forgot-password">password reset page</AppLink>, enter your email or phone number:

- **Email**: you receive a reset link (valid for 1 hour by default). Open it to set a new password.
- **Phone**: you receive a verification code. Enter it to set a new password.

When the deployment has no working email or SMS service for the channel you chose, the page says so after you submit (the email or SMS service is not configured), so that nobody waits for an email that will not arrive.

## Sign-out {#logout}

Click "Sign out" in the account menu in the page header. Signing out **deletes the session record on the server**, and the previous token becomes invalid immediately. After using a shared computer, always sign out instead of just closing the browser.

## Account status {#status}

| Status | Meaning | At sign-in |
| --- | --- | --- |
| Active | Normal | Allowed |
| Pending verification | Registered, but the email is not verified | Blocked, with a prompt to check the verification email |
| Disabled | Deactivated by an administrator; historical ownership is kept | Blocked |
| Locked | Locked by an administrator | Blocked |

Blocking is handled in one place, in the login hook of the users collection. The workbench sign-in page is the only way in: visiting a page of the admin panel (the Payload management panel) without a session first takes you to the sign-in page, and you return to that page after signing in.

## Two-factor authentication {#two-factor}

On the account security page (<AppLink to="/account/security">/account/security</AppLink>, "Account security" in the account menu of the page header) you can turn on two-factor authentication for yourself: besides the password you enter a 6-digit code from an authenticator (TOTP, changing every 30 seconds; Google Authenticator, Microsoft Authenticator and 1Password all work).

:::note Names in two languages
The account security page and the "My API usage" page (`/account/api-usage`) follow the interface language: the English names on this page are the ones shown in the English interface. The Chinese ones are listed here so that the buttons can also be found on a Chinese screen: `开启双因素认证` (turn on two-factor authentication), `验证并启用` (verify and turn on), `停用双因素认证` (turn it off), `下线` (sign one session out) and `全部设备下线` (sign out everywhere).
:::

**Turning it on**:

1. Click "Turn on two-factor authentication". The page shows a Base32 secret — add it by hand in the authenticator (this step also invalidates a secret and backup codes generated earlier but never enabled).
2. **Keep the 8 one-time backup recovery codes somewhere offline.** They are shown this once only; with the phone lost they are what gets you back in, and each works once.
3. Enter the current 6-digit code from the authenticator and click "Verify and turn on".

From then on, every **password sign-in** is followed by one more question on the sign-in page, the "two-factor code": enter the authenticator code, or one backup recovery code.

**Turning it off**: on the account security page enter the current authenticator code or a backup recovery code and click "Turn off two-factor authentication". With the phone lost and the backup codes used up, ask an administrator with the "Users: manage" permission point to turn it off in the admin panel (the audit entry says it was forced by an administrator), then sign in again and turn it back on.

:::tip What changes and what does not
Only sign-in gains a step: **password sign-in and SMS code sign-in** both ask for an authenticator code or a backup code afterwards (on SMS sign-in the authenticator code field appears after the SMS code). Two things stay the same: sessions that are already signed in remain valid, and API keys calling the open API are not affected. Single sign-on asks for no authenticator code — the extra check there is the job of the company's identity provider. The authenticator secret is stored on the account, encrypted with the application key; the backup codes are stored as hashes only.
:::

## Notification language {#notification-language}

"Notification language" on the account security page decides the language your notification emails are written in: review assignments and overdue reminders, approval results, mentions in comments, material change requests and API quota alerts. Pick a language in the drop-down and click "Save"; it takes effect at once and every email sent afterwards uses it. While nothing is chosen the drop-down shows "System default (Chinese)". On a Chinese screen the card is called `通知语言`, the default option reads `跟随系统默认（中文）` and the button is `保存`.

It is a separate setting from the interface language in the page header: the bell and the notifications page follow the interface language, email follows the notification language. The interface language lives in the browser, and the worker that sends email knows nothing about it, so after switching the interface to English you still have to choose the notification language here to receive English email. An administrator can also choose it for an account under "Users" in the admin panel (that change is written to the [audit log](/user-guide/admin#audit); changing your own on the account security page is not).

Event notifications pushed to group bots (WeCom / DingTalk / Feishu) go to one group and cannot be split per person: one push per language among the people notified, each in its own language, and each person reads their own.

## Active sessions {#sessions}

Sessions are kept on the server, not in the browser. The lower half of the account security page is "Active sessions": one row per session with its identifier, sign-in time and expiry time.

- "Sign out" at the end of a row invalidates that one session at once (for instance when you forgot to sign out on a shared computer).
- "Sign out everywhere" takes you off every device, including the current one; you have to sign in again afterwards. Use it after changing the password or when the account may be compromised.
- An administrator can force every device of an account offline in [User management](/user-guide/admin#users).

A session with "Remember me" expires after 30 days, without it after 8 hours. Signing out and signing off a device both **delete the session record on the server**, and the previous token becomes invalid immediately.

## Enterprise sign-in {#sso}

When the company runs a central identity provider, administrators can configure enterprise sign-in: the sign-in page shows a button for it, which takes you to the company's sign-in page and back to AutoBOM. There can be several buttons — one per provider the administrator has configured and enabled (the button shows the name the administrator gave it, for example "Sign in with ACME Pass"), plus the built-in one configured via environment variables, labelled "Sign in with your company account (OIDC)". Supported protocols: OIDC (discovery), generic OAuth 2 (authorization code + PKCE) and OAuth 1.0a — as a user they all work the same: click the button, sign in on the company page, come back.

- On the first enterprise sign-in, AutoBOM looks for a local account by the identifier from the identity provider first and by email address second; when neither matches, an account is created only when the administrator switched "auto-provision" on explicitly, otherwise the sign-in is refused.
- Linking an existing account by email address requires the company side to have confirmed that the address is yours (the provider sends a verified flag, or the administrator has confirmed that this provider is trustworthy). An unconfirmed address cannot claim an existing account, and by default it cannot create a new one either.
- When the sign-in does not go through, the browser receives a short message (in the interface language). The possible ones:
  - "Enterprise single sign-on is temporarily unavailable. Contact an administrator." — the deployment is misconfigured, or the company's service is temporarily unreachable; the concrete reason is only in the server log, please contact an administrator.
  - Messages that the email address was not verified, that no usable email address was returned, or that the account is not registered in AutoBOM yet — one for each of those situations. None of them reveals whether that email address has an account in the system.
  - A message that the account is disabled or locked — contact an administrator.
  - A message that the enterprise sign-in state is invalid or has expired and the sign-in should be started again — the sign-in was left open too long, or the same sign-in was submitted twice; go back to the sign-in page and click the button once more.
- Somebody who is already signed in can **link** an external identity to their account in the "Enterprise accounts" block on the account security page (click "Link `{name}`", which jumps to the company's authorization page and comes back), and sign in with it afterwards. The linked list shows provider, linked at and last sign-in per row; "Unlink" asks for confirmation twice. An account whose enterprise identity is its only remaining way in cannot unlink it (for instance when the account has no password).
- Enterprise sign-in replaces the sign-in step only; permissions, roles and customer scope are still managed inside AutoBOM.
- The configuration is in [Configuration · Enterprise sign-in](/dev/configuration#oidc) and [Configuration · Providers configured in the admin panel](/dev/configuration#sso-providers); the security design is in [Security · Enterprise sign-in](/dev/security#sso).

## Security audit {#audit}

The following actions are all written to the <AppLink to="/admin/collections/audit-logs">Audit Logs</AppLink>, which only administrators, Material Engineers and auditors can view:

- `login` Successful sign-in (the actor is the user themself)
- `login_failed` Failed sign-in (only the account that was tried is recorded; **the password is never recorded**)
- `login_blocked` Blocked because of the account status
- `logout` Sign-out

Administrators and Material Engineers cannot delete an account that has business records (it has done manual reviews or triggered import jobs). They can only deactivate it. This keeps "who confirmed this" in the history traceable at all times.

## My API usage {#api-usage}

Once an administrator issues API keys for you at the [integrations desk](/user-guide/admin#integrations), click "My API usage" on the <AppLink to="/account/security">Account security</AppLink> page (or open <AppLink to="/account/api-usage">/account/api-usage</AppLink> directly) to see the usage of every key you own:

- **Daily quota and today's conversions**: how many conversions each key has used today out of its quota, with a progress bar that turns to the warning colour at the alert threshold and to the danger colour once used up; the thresholds you were already alerted about today are listed underneath.
- **The last 7 days, day by day**: requests, conversions, converted rows, rate limited and denied counts, by calendar day of the statistics time zone.
- **Export**: the detail of the last 7 / 30 / 90 days as CSV (Excel opens it directly). A program calling the API with the same key can export the same numbers with `GET /api/v1/usage/export`, see [Public API · Usage](/api/integrations#usage).

Keys owned by other accounts never appear here. When a key has a daily conversion quota and today's conversions reach an alert threshold (80% and 100% by default), you get an in-app notification and an email that link to this page; ask an administrator to raise the quota at the integrations desk when it is not enough.
