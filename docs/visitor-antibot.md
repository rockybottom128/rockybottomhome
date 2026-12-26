# Visitor email anti-bot protection — owner setup handoff

Prepared 2026-11-12 for local candidate **0.6.8.0**, branch **scott/review-visitor-antibot**, based on main `5acbb645028f215b991ca31df386b9c3c7fd6cef` (PR #26). This document describes pending setup, not verified remote configuration. The batch is local only until separately authorized for development publication. No migration is required.

Repository on this PC: `/home/scott/.codex/.chatgpt-projects/g-p-6abf19533a048191a669b3a8e3cac6ea/website`. A copy of this handoff is saved in `/home/scott/data/shared/Rocky Bottom visitor anti-bot owner setup handoff.md` for the owner-account session. The shared copy records the finished local commit. An unpublished local branch cannot yet be fetched from GitHub.

## What changes

Only `POST /api/visitor/send`, including resends, requires a fresh Turnstile proof. The public and MLS email entry pages display a Managed widget. The Worker validates the proof with Cloudflare before creating visitor/email-challenge records or reserving email capacity. It checks the exact configured hostname, `visitor_email` action and five-minute age, then atomically claims a keyed digest in D1. This prevents simultaneous reuse even when the provider has not yet converged on a redemption. Digests expire after ten minutes and use the existing expired-record cleanup. No raw proof is stored or logged.

A separate limit of 20 challenge attempts per IP per minute protects Siteverify calls. Existing email restrictions, send cooldown, sending budgets, OTP attempt limits, one-hour visitor sessions, booking approval and message access checks continue to apply. The secret key remains server-only. Missing/invalid setup or provider failure stops new verification email requests; it never permits an unverified request. Visitors see a retry/unavailable message. An already emailed code can still be verified, and an existing session can continue without Turnstile. Owner sign-in is unchanged.

The widget uses compact sizing so it fits narrow cards. The browser discards a token after each attempted send and handles expiry, timeout and loading failures. Once a code is sent the check is hidden, because entering the code does not need it. Resend code shows a fresh check and sends by itself when that check passes; Change email brings the original check back. The report-only content policy permits `https://challenges.cloudflare.com` scripts and frames; enforced security headers retain their existing protections.

## Owner-account setup before publishing

Use the existing owner Cloudflare account. No GitHub workflow changes or new contributor permissions are needed.

1. In Cloudflare **Turnstile**, create two separate **Managed** widgets using [the dashboard setup guide](https://developers.cloudflare.com/turnstile/get-started/widget-management/dashboard/). Give them descriptive names such as “Rocky Bottom visitor email — dev” and “Rocky Bottom visitor email — production.”
2. Restrict each widget to its matching hostname in the table below. Keep pre-clearance disabled. Do not enable Any Hostname, add broad worker-domain permissions, or use Cloudflare's dummy/test keys on either deployed environment.
3. In each target Worker's **Settings → Variables and Secrets**, add these two **runtime encrypted secret bindings** using that environment's matching widget values: `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY`. The site key is public by design and will appear in the form; storing it as a runtime secret binding keeps it out of Wrangler's ordinary vars replacement. The secret key must never appear in source, build variables, chat, screenshots or this handoff. Preserve all existing bindings. Store recovery copies in the owner's password manager.
4. Leave `TURNSTILE_MODE` unset on deployed Workers; unset means Managed verification. Never copy `local-test` from a local fixture. If changing bindings requires the dashboard to publish a Worker version, preserve the currently deployed code and other settings; this setup is not permission to promote the remediation source to production.

| Environment | Worker | Widget hostname |
| --- | --- | --- |
| Shared dev | `rockybottomhome-auth-dev` | `rockybottomhome-auth-dev.accts-e61.workers.dev` |
| Production | `rockybottomhome` | `rockybottomhome.com` |

Authentication intentionally uses each Worker's canonical `APP_ORIGIN`. Generic production-Worker branch previews have no auth database and are not the place to test this flow. Do not broaden hostname/origin policy to make those previews authenticate. Keep the original preview build check passing.

The owner can provision both sets of bindings before application publication. Test the application on shared dev first. Production promotion remains the normal owner-reviewed PR merge after dev acceptance. Confirm runtime bindings survive the development deploy and later production deploy; no real keys are committed in Wrangler files.

## Development acceptance and production follow-up

After explicit publication authorization, the contributor publishes the committed branch with `npm run publish:dev -- --publish`, opens its PR to main and requests owner review. Verify feature and shared-dev builds and `/version.json` at 0.6.8.0 (or the refreshed candidate if main has advanced). No migration command is needed for this batch.

On the canonical shared-dev URL, the owner should use an ordinary desktop browser and a physical mobile browser:

1. Open `/viewings/` and `/viewings/mls/` anonymously. Confirm the security check loads, is usable by keyboard, and fits the form. If an interactive check appears, the human completes it.
2. Request one code for an approved, owner-controlled recipient; verify normal receipt and email sign-in. A real delivery consumes the existing allowance. Do not use fictional local-fixture addresses on shared dev.
3. Confirm Verify email needs no additional challenge; the signed-in page, viewing request and messages remain available under their existing eligibility rules. Check Change email/sign-out returns to the initial form. Resends must wait for the cooldown and use a fresh check.
4. Confirm the Turnstile dashboard records successful server-side validations. Review failed-check rates and legitimate-user complaints. Do not log raw proofs or email codes to investigate failures.
5. If setup is missing, the page should show temporary unavailability, not an unprotected email form. Invalid proofs receive 403; missing setup/provider unavailability receives 503; throttling receives 429. Existing OTP/session routes are not dependent on Turnstile availability. Provider failures and replay cases are covered by mocked/local tests; do not repeatedly burn real email quota to recreate them.

Once the owner merges the reviewed PR, verify the successful production build, release tag and live version, then repeat one approved-recipient verification on the production hostname. This handoff does not claim real-widget or real-mail validation has already happened.

If the widget fails, check the exact hostname, key pair, runtime binding names and mode before changing code. Restore the correct bindings or fix forward. Do not disable verification or add an agent/user-agent bypass. If an owner chooses to roll back the code, earlier code lacks this protection: pause visitor verification/booking first using the existing owner control and explicitly decide when to reopen. Retain existing data and additive migrations; this batch has no schema rollback.

## Local validation and fixture setup

`npm run test:auth:isolated` creates a disposable loopback Worker with fake mail and explicitly sets `TURNSTILE_MODE=local-test`. That mode accepts only fixture tokens and requires both an HTTP loopback origin and `MAIL_MODE=test`. Copying it to a remote environment or real-mail setup fails closed. The fixture does not call Cloudflare or send actual email. Real keys inherited from the shell are excluded from this test Worker.

For a deliberately configured offline local preview, set the same mode only in ignored `.dev.vars`, keeping loopback `APP_ORIGIN` and fake mail. A local preview using real email needs its own actual widget keys and allowed local hostname; do not add localhost to the production widget. Do not use dummy Cloudflare keys with this implementation: it explicitly rejects them. Tests fake the provider contract instead.

Validation performed for this batch: full build, TypeScript checks, all 119 unit tests including bad/missing/expired/wrong-host/wrong-action proofs, provider outages, concurrent reuse and client lifecycle; isolated owner/visitor/booking integration tests with proof rejection before email budget charges; and local browser checks of fake-mail requesting, resend cooldown, code verification, signed-in challenge omission and sign-out. Narrow-screen inspection used local fixture mode, so actual Turnstile rendering and physical-device acceptance still require the owner tests above. Version checks and a deployment dry run do not publish anything.

## Personal AI agents: intended compatibility and next step

This change leaves public browsing open and does not add challenges to verified booking or messaging operations. However, it **can interrupt a personal AI agent's initial sign-in or a resend**. Cloudflare currently says automated browsers are unsupported for solving production challenges; see [supported browsers](https://developers.cloudflare.com/cloudflare-challenges/reference/supported-browsers/). A human may need to complete the initial security/email verification in their own browser. This is not a promise that every agent browser will work, and the existing visitor session expires after one hour. No standalone delegated-agent access is implemented in this batch.

Recommended future batch: add explicit, revocable delegation from a verified human to an identified agent. Scope access separately for reading availability, submitting a viewing request, and sending messages; expire grants, record actions under both human and agent identities, and require human confirmation for booking/cancellation commitments. Reuse the same availability, eligibility, rate/budget and owner-approval rules. Choose the authorization protocol when implementing that batch against the actual supported agent clients. Prefer a dedicated authorized API path over trying to make agents solve human checks. Never exempt a caller solely because of its User-Agent, a claimed “AI assistant” identity, or a shared unrestricted API key. Any later Cloudflare bot/WAF changes should also be reviewed for effects on authorized agents and public browsing.

The present work does not close off that design. It puts the anti-abuse check at one email-send entry point that a future authenticated delegation flow can replace with an equally strong authorization check.

Technical references: [server-side validation and token reuse](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/), [widget behavior](https://developers.cloudflare.com/turnstile/get-started/client-side-rendering/widget-configurations/), and [content policy requirements](https://developers.cloudflare.com/turnstile/reference/content-security-policy/).
