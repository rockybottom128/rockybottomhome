# Website conversations — 0.4.1.0 development candidate

Owner-requested update within the 0.4 release family. Branch `rockyadmin/visitor-messaging`. The owner authorized committing and publishing this reviewed batch to shared dev on October 11, 2026. Production promotion remains separately authorized.

## Behavior

- The owner dashboard has a shared Messages block. Visitor rows group independent subject threads. The top counter counts threads needing an owner reply, not unread messages or distinct visitors. Reading does not clear attention.
- Verified visitors with at least one requested or approved booking that ends in the future or ended less than 30 days ago can start topics. The cutoff is exclusive at exactly 30 elapsed days (30 × 24 hours); canceled bookings do not qualify. Eligibility is checked again inside the create transaction. Any active owner can start a topic with the same eligible visitors, including visitors with no prior conversation. The request must exist; verification alone is insufficient.
- Either side can reply to existing threads after all bookings are completed or canceled. History is retained. Existing visitor sign-in, email policy and the visitor enable switch continue to apply; paused visitor access blocks the visitor inbox as well.
- Visitor messages set `needs_owner`; owner messages set `waiting_visitor`. Owners can record `resolved` or `external`. Any subsequent reply reopens a thread with the appropriate attention status. A closed thread cannot be closed again or switched to the other closure state until a new message reopens it; the server enforces this as well as the UI. Closure controls sit below the reply form and are disabled while a draft is present. Sending a reply already clears owner attention; closure is a separate action for when no reply is needed.
- Owner messages are attributed to the actual owner in the owner inbox. Visitors see “Owner”; personal owner email addresses are not returned in visitor message histories. All active owners share permissions. Removal immediately prevents access.
- Replies use the last viewed revision. A competing reply or resolution causes a conflict instead of silently clearing newer attention. Refresh loads the new history and retains the draft in the current tab. Drafts are not saved across reloads or sign-out.
- Retry keys prevent duplicate saved sends. Plain text only, 120-character subjects and 2,000-character message bodies. No attachments, rich HTML, editing or deletion.
- Refresh messages is explicit. No background polling or real-time delivery yet. Conversation entries provide author/time/status history and appear in the general activity block without message bodies.
- Each owner message is emailed to the visitor; see “Emails to visitors” below. Visitor messages do not email the owners. The old direct-email compose control is replaced with a link to website messages; the legacy booking-mail API remains for compatibility.
- Future owner notifications should link back to `/owner/dashboard/#messages`. External email replies are not imported.

## Questions before booking, and limits (0.9.0.0)

This section replaces the older rule that a visitor needs a viewing to start a topic. Owners still can only start one with a visitor who has a viewing. The numbers are in `src/lib/viewings/limits.ts`. A day means the last 24 hours.

- **Without a current viewing** (none requested or approved, or it ended 30 or more days ago) a verified visitor can have one open conversation and send 3 messages, then waits for an owner. An owner's message, or marking a thread as continued outside the website, allows 3 more. Closing a thread as resolved does not. The count covers all the visitor's threads.
- **With a current viewing** a visitor can start several topics. Everyone is limited to 20 messages a day. Owners are not limited by these rules.
- **Across the site**, visitors without a current viewing can start 25 conversations a day. Conversations of blocked visitors do not count.
- The limits are checked in the same transaction as the write, so sends that race cannot pass them. The visitor's inbox says how many messages are left.
- **Block and hide**, under a conversation, sets `visitors.blocked_at`. It ends the person's access even when an Allow rule matches their address, takes their conversations out of the inbox and counts, and cancels unsent message emails to them. Nothing is deleted, viewing requests stay on the calendar, and Unblock under Blocked visitors reverses it. Every write a visitor can make (messages, requests, cancellations, profile) checks for a block inside its own transaction, so one that was already under way is refused too. Claude can see who is blocked but cannot block or unblock.
- A reply to someone without a booking is emailed as usual. Its outbox row has a `visitor_id` and no booking. If it is not sent, it can be sent from Email delivery issues.
- These limits are per email address. They do not stop someone who has many addresses, and they do not protect the daily allowance of verification codes.

## Schema and deployment

`0010_conversations.sql` adds `conversation_threads`, `conversation_entries` and indexes. No existing table, account, request or email record is modified, imported or deleted. Entries and thread changes commit in one D1 batch; write-time eligibility/permissions, revision conditions and unique constraints protect races and retries. Optional booking links are validated to belong to the thread visitor; the initial general inbox composer is visitor-based.

Apply migration 0010 before starting this code against a database. It has been applied only to local preview storage. Before separately authorized production promotion, take/verify a production recovery point, review the additive SQL and apply it under the existing release procedure. Old code ignores the new tables; rolling back code hides conversations but retains their records. Do not drop them to roll back. The authorized shared-dev publication uses the established dev command, which applies pending migrations to the dev database before deploying.

## Local review

- Existing authenticated preview: `http://127.0.0.1:4324/owner/dashboard/#messages` and `http://127.0.0.1:4324/viewings/messages/`.
- No-sign-in sample: `http://127.0.0.1:4324/message-preview/`. It is loopback-only, uses fictional browser memory, sends no requests to the message API and resets on reload. Switch between owner and visitor views to try both sides. It returns 404 for non-loopback hosts or a configured remote origin.
- `npm run test:messages`: SQLite coverage for threads, attention, isolation, eligibility, removed owners, retry/collision handling, competing replies, resolution/reopening and retained histories.
- `npm run test:auth:isolated`: disposable Worker/database with fake mail exercises authentication, CSRF, message routes, shared dashboard counter, visitor history redaction and the pause switch alongside existing booking flows.

## Messaging remediation — 0.6.6.0 local candidate

Inbox responses load up to 200 threads, eligible recipient responses up to 100 visitors, and histories up to 100 entries. Explicit load-more controls retain access to older data. Stable cursors break timestamp ties with thread IDs; recipient cursors use email and ID; history uses immutable thread revisions. Every page repeats authorization and visitor isolation. History first shows the latest entries in chronological order; loading earlier messages does not advance the viewed revision, clear a draft, or silently accept a competing reply. Visitor responses continue to redact owner email labels.

The dashboard counter covers all threads needing an owner reply, including unloaded pages. Visitor-group badges and search/needs-reply filters describe loaded threads only. Refresh returns to the newest page and retains current-tab drafts. If a selected new-topic recipient is no longer on the loaded page, the composer requires a fresh recipient choice instead of silently switching to the first visitor. Threads updated during paging can move into an already-read range; refresh the inbox for current ordering. No records are deleted by these limits. Existing conversations remain readable and repliable after the new-topic eligibility window expires or bookings are canceled, subject to the existing sign-in/access controls. Replaying an already-saved create request remains idempotent after expiry.

No migration or infrastructure change is required. Owner notifications, retention policy, attachments and server-side search remain future work. Tests cover cutoff boundaries, transaction-time eligibility, tied ordering across pages, complete counts, older history, malformed cursors, privacy and authenticated routes.

## Emails to visitors

When an owner starts a conversation or replies, from the dashboard or through Claude, the visitor is emailed the message itself with a link to reply. The email always says to reply on the website, because email replies are not monitored. It is kept short: the message, one line about replying, a short note and the link.

The main link is `/viewings/link/#<code>`. Its button signs the visitor in without an emailed code and opens their messages. The email went to the address that a code would prove, so it carries the same proof.

- The link is a shortcut, not a replacement: signing in with an emailed code works at any time, before or after the link is used or expires. The email and the page say so. The email carries only the one link.
- A code works once, for 24 hours after sending, and gives the usual one-hour visitor session. Email rules and the visitor switch are checked again when it is used.
- It is after the `#`, so it is not sent in the page request or written to request logs. Opening the page does not use it, only the button does, because mail scanners open links.
- `visitor_sign_in_links` holds only keyed digests. The saved email, the dashboard and Claude's preview show `#one-time-code-added-when-sent` in its place. Each delivery attempt makes a new code. Expired rows are cleaned up with other expired records.
- Anyone who gets the email before the code is used can sign in as that visitor, and can then read their messages and see, make or cancel their requests. The email says the link is just for them.

The second link, `/viewings/messages/`, is for later: a signed-out visitor goes to `/viewings/?next=messages` and lands on their messages after entering a code. Only the value `messages` is recognized; it is never used as an address.

- The email is saved in `email_outbox` in the same transaction as the message, with the deduplication key `conversation:<entry id>`, so one saved message has at most one email. The email is filed under the conversation's booking or else the visitor's current or latest one, and appears in that booking's email history. Without any booking it has only a `visitor_id`.
- Delivery is attempted once, right after saving. A failure never undoes the message. Unsent and uncertain emails appear under Email delivery issues with the same retry and review rules as booking emails. Approving or canceling a booking does not affect them. An unsent one is dropped once the visitor replies or the thread is closed.
- Visitor email rules apply. These emails have their own allowance of 15 a day and 10 an hour per recipient, so messages cannot use up the approval and cancellation allowance. The total stays at 100 a day; verification codes went from 60 to 45.
