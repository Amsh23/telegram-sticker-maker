# Telegram Sticker Maker Bot

A production-oriented Telegram bot built with **Cloudflare Workers** and **Durable Objects**. It collects forwarded Telegram stickers, persists collection state, creates Telegram sticker sets, and keeps a history of completed packs.

## Current implementation status

This README describes the implementation in the current repository. The bot does not use a simplified demo flow: collection state, completed packs, update deduplication, alarm recovery, and partial pack creation recovery are implemented in Durable Object storage.

The repository has not performed a live Telegram staging test with a real sticker-set owner. The implementation uses one unified pack and sends each sticker with its own Telegram format.

The production Worker runs on Cloudflare Workers and does not require a local PC to remain available. Telegram sends updates to the HTTPS webhook, and Durable Object alarms handle automatic collection finalization.

## Features

### Collection

- Accepts forwarded regular stickers.
- Supports static (`WEBP`), animated (`TGS`), and video (`WEBM`) sticker formats.
- Detects formats from Telegram's `is_animated` and `is_video` fields.
- Rejects mask and custom emoji sticker types.
- Prevents duplicate stickers using `file_unique_id`.
- Importing a single sticker from a Sticker Set adds the complete set to the active collection.
- Enforces a 120-sticker limit per format.
- Resets a 10-second inactivity timer whenever a sticker is added.
- Automatically finalizes after ten seconds of inactivity.
- Supports manual `/done` finalization.
- Supports `/cancel`.

### Pack management

- Uses one collection with a user-defined title.
- Creates one unified pack for a collection, including static, animated, and video stickers.
- Allows users to add new stickers to a previously completed pack.
- Allows users to paste a `t.me/addstickers/...` link to append to any accessible regular pack.
- Supports Persian and English interface languages.
- Exports completed pack history as a JSON document.
- Provides a restricted admin panel for users, collections, stickers, exports, and deletion.
- Keeps a completed pack history in Durable Object storage.
- Stores the Telegram pack name, title, format, count, and link.
- Resumes partial pack creation using `getStickerSet`.
- Reconciles already-added stickers before continuing.
- Adds missing stickers with bounded parallelism of five concurrent requests.
- Prevents a second pack from being created when the first create request succeeded but its response was lost.

### Bot interface

- Persian-friendly main menu and messages.
- Inline keyboard navigation.
- Callback-query handling.
- Telegram command menu registration.
- Completed pack links through `t.me/addstickers/<pack_name>`.

## Commands

| Command | Purpose |
| --- | --- |
| `/start` | Show the main menu |
| `/newpack` | Start a new collection |
| `/add` | Add stickers to an existing pack using a Telegram link |
| `/done` | Finalize the current collection immediately |
| `/cancel` | Cancel collection while it is not being created |
| `/count` | Show collected sticker statistics |
| `/mypacks` | Show previously completed packs |
| `/export` | Export completed pack history as JSON |
| `/help` | Show instructions |
| `/settings` | Show current interface and collection settings |
| `/status` | Show current collection status |
| `/admin` | Open the admin panel (admin user only) |

The main menu contains buttons for new collection, status, count, completed packs, help, and settings.

## Architecture

```text
Telegram
  -> HTTPS webhook
  -> Cloudflare Worker
  -> per-user Durable Object (`user-<telegram_id>`)
  -> Durable Object SQLite storage
  -> Telegram Bot API
```

### Worker

The Worker:

- Accepts only `POST` webhook requests.
- Verifies `X-Telegram-Bot-Api-Secret-Token`.
- Limits request body size to 1 MB.
- Routes each Telegram user to an isolated Durable Object.
- Handles message and callback-query updates.

### Durable Object

`StickerSession`:

- Serializes updates for each user.
- Stores active collection state in Durable Object SQLite.
- Stores stickers and pack creation parts.
- Stores processed update IDs.
- Stores completed packs.
- Uses a Durable Object alarm for ten-second inactivity.
- Migrates legacy `"session"` key storage from earlier versions.

### Persistence tables

- `session` — active collection state and creation phase
- `stickers` — collected stickers
- `pack_parts` — per-format creation state
- `completed_packs` — completed Telegram pack records
- `processed_updates` — webhook update deduplication
- `settings` — current interface settings

The `STATS` Durable Object stores global totals:

- Unique users
- Completed collections
- Completed packs
- Added stickers
- Static, animated, and video counts

## Sticker format behavior

The official Bot API defines:

- `static` for `.WEBP` or `.PNG`
- `animated` for `.TGS`
- `video` for `.WEBM`

The bot identifies the format using the sticker object:

- `is_video` → `video`
- `is_animated` → `animated`
- otherwise → `static`

### Mixed-format behavior

The Telegram Bot API accepts a per-sticker `format` field in `InputSticker`. The bot uses one pack and sends the correct format for every sticker:

- Static stickers use `static`.
- Animated stickers use `animated`.
- Video stickers use `video`.

Telegram's hard regular sticker-set limit still applies. A regular set can contain at most 120 stickers. The bot cannot bypass this platform limit.

Before relying on mixed-format sets in production, perform a live staging test with a real sticker-set owner and test stickers.

## Reliability and recovery

### Update deduplication

Telegram webhook updates are keyed by `update_id`. Repeated delivery is ignored after the update is processed.

### Partial creation recovery

Before creating a pack:

1. The generated pack name is stored.
2. `getStickerSet` checks whether the pack already exists.
3. Existing stickers are reconciled by `file_unique_id`.
4. Missing stickers are added with bounded parallelism of twenty requests.
5. Creation progress is persisted after each successful add.

This allows the bot to resume after Worker interruption or a lost Telegram response.

### Adding stickers to an existing pack

`/mypacks` displays completed packs as inline buttons. Selecting a pack starts an append collection:

1. The existing pack name and title are stored in the active session.
2. New stickers are collected normally.
3. `/done` or the inactivity alarm starts reconciliation.
4. `getStickerSet` retrieves the existing set.
5. Existing stickers are skipped by `file_unique_id`.
6. New stickers are added with `addStickerToSet`.
7. The completed pack record is updated with the new total count.

The bot also accepts a direct pack link:

1. Send `/add` or choose **افزودن به پک**.
2. Choose **افزودن کل پک** to import a complete source pack, or **افزودن تکی** to add each forwarded sticker directly.
3. Send a link such as `https://t.me/addstickers/PackName_by_BotUsername`.
4. The bot verifies the pack and its current sticker count.
5. In **کل پک** mode, forwarding a sticker from a source set imports the complete set immediately.
6. In **تکی** mode, each forwarded sticker is added immediately without the ten-second collection delay.

The bot only accepts regular packs. Mask and custom emoji packs are rejected. The Telegram limit of 120 stickers per regular set remains enforced.

### Language settings

The `/settings` menu supports Persian and English. The selected language is persisted in Durable Object SQLite storage.

### History export

Send `/export` or use the export button in `/mypacks`. The bot sends a JSON document containing:

- Export timestamp
- Total completed packs
- Pack name, title, format, sticker count, link, and creation timestamp

### Admin panel

`/admin` is restricted to the Telegram User ID stored in the `ADMIN_USER_ID` Cloudflare secret. The panel lists users and completed collections, shows active collection status, exports full JSON records, and can delete a user or collection after confirmation.

### Failed creation

If creation fails:

- Collection data remains in Durable Object storage.
- The failed phase and safe error code are persisted.
- The user is told to retry `/done`.
- A later retry resumes existing pack parts.

### Telegram API handling

- Ten-second request timeout.
- Bounded retries for network failures and HTTP 5xx responses.
- 429 handling using `retry_after`.
- Exponential backoff for network and server failures.
- Safe, structured error logging without bot tokens or request URLs.

## Project structure

```text
src/
  index.ts             Worker and Durable Object orchestration
  telegram-types.ts    Telegram and application types
  telegram-api.ts      Telegram API client and retry handling
  telegram-ui.ts       Persian messages and inline keyboards
  session-store.ts     Durable Object SQLite persistence
  pack-builder.ts      Format detection and pack creation recovery
tests/
  pack-builder.test.ts
  telegram-api.test.ts
setup-webhook.ps1       Telegram webhook and command setup
wrangler.toml          Worker and Durable Object binding
```

## Requirements

- Node.js 22.19.0 or newer
- npm 10 or newer
- A Telegram bot token
- A Cloudflare account
- Wrangler 4

The current Wrangler version requires Node 22.19.0 or newer.

## Installation

```powershell
git clone <repository-url>
cd telegram-sticker-maker
npm install
```

For a clean dependency install:

```powershell
npm ci
```

## Configuration

### Local development

Create `.dev.vars` in the project root:

```text
BOT_TOKEN=<telegram_bot_token>
BOT_USERNAME=<bot_username_without_at>
WEBHOOK_SECRET=<random_webhook_secret>
```

`.dev.vars` is ignored by Git.

Do not commit:

- Bot tokens
- Webhook secrets
- `.env`
- `.dev.vars`
- Cloudflare credential files

### Cloudflare production secrets

Set the production secrets with Wrangler:

```powershell
npx wrangler secret put BOT_TOKEN
npx wrangler secret put BOT_USERNAME
npx wrangler secret put WEBHOOK_SECRET
npx wrangler secret put ADMIN_USER_ID
```

`BOT_TOKEN` and `WEBHOOK_SECRET` must be treated as secrets. `BOT_USERNAME` is the bot username without `@`.

The Worker uses only:

- `BOT_TOKEN`
- `BOT_USERNAME`
- `WEBHOOK_SECRET`
- `ADMIN_USER_ID`
- `SESSIONS` Durable Object binding
- `STATS` Durable Object binding

`WORKER_URL` is used only by `setup-webhook.ps1` and is not a Worker binding.

## Cloudflare deployment

### Continuous production operation

The production endpoint is:

```text
https://telegram-sticker-maker.am-shiii2003.workers.dev
```

Once deployed, Cloudflare keeps the Worker available continuously:

- Telegram webhooks are handled by the Cloudflare Worker.
- Collection timers are Durable Object alarms, not local process timers.
- Durable Object SQLite storage survives Worker restarts and deployments.
- A local PC is not required for bot availability.
- Production secrets remain in Cloudflare secret bindings.

### Validate locally

```powershell
npm run typecheck
npm test
npx wrangler deploy --dry-run
```

### Deploy

```powershell
npm run deploy
```

### GitHub Actions deployment

The repository includes `.github/workflows/deploy.yml`. On every push to `main`, GitHub Actions:

1. Installs dependencies with `npm ci`.
2. Runs TypeScript checks.
3. Runs tests.
4. Deploys to Cloudflare Workers.

The GitHub repository secret `CLOUDFLARE_API_TOKEN` must contain a Cloudflare API token with Worker deployment permission. The account ID is configured in the workflow.

The Durable Object binding is declared in `wrangler.toml`:

```toml
[[durable_objects.bindings]]
name = "SESSIONS"
class_name = "StickerSession"

[[migrations]]
tag = "v1"
new_sqlite_classes = ["StickerSession"]
```

After changing bindings or the Durable Object class, regenerate types:

```powershell
npx wrangler types
```

Do not manually edit `worker-configuration.d.ts`.

## Webhook setup

Create `.env` locally:

```text
BOT_TOKEN=<telegram_bot_token>
BOT_USERNAME=<bot_username_without_at>
WORKER_URL=https://<worker-name>.<account>.workers.dev
WEBHOOK_SECRET=<same_secret_set_in_cloudflare>
```

Run:

```powershell
.\setup-webhook.ps1
```

The script:

- Configures the Telegram webhook.
- Sends the webhook secret token.
- Requests `message` and `callback_query` updates.
- Registers the bot command menu.
- Exits non-zero if Telegram rejects the webhook or command setup.

The script never prints the token or webhook secret.

## Usage

1. Send `/start`.
2. Choose **پک جدید** or send `/newpack`.
3. Send the pack title.
4. Forward static, animated, or video stickers.
   - If one sticker belongs to a Sticker Set, the bot imports the complete set.
5. Wait ten seconds or send `/done`.
6. Open the returned `t.me/addstickers/...` link.
7. Use `/mypacks` to view completed packs.
8. Use `/add` with a Telegram pack link to append stickers to an existing pack.

## Limitations

- Only regular stickers are supported.
- Mask stickers and custom emoji stickers are rejected.
- The implementation attempts one unified mixed-format pack; Telegram may reject a format combination.
- A live Telegram staging test with a real sticker-set owner is required before claiming mixed-format support.
- A Telegram regular sticker set can contain at most 120 stickers; the bot cannot bypass this limit.
- Telegram API calls depend on Telegram availability and rate limits.
- Completed packs are stored in each user's Durable Object and remain available until the Durable Object storage is deleted.

## Troubleshooting

### TypeScript or Wrangler requires a newer Node version

Use Node.js 22.19.0 or newer:

```powershell
node --version
```

### Webhook returns 401

Ensure `WEBHOOK_SECRET` is identical in:

- Cloudflare Worker secrets
- `.env` used by `setup-webhook.ps1`

### Bot does not receive inline button clicks

Ensure `setup-webhook.ps1` has configured `callback_query` in `allowed_updates`.

### Pack creation fails

- Run `/status`.
- Retry `/done`.
- Check Cloudflare logs for the safe error code.
- Confirm the bot token and bot username are correct.
- Confirm the sticker set name ends in `_by_<bot_username>`.

### Existing collection state was lost

The bot migrates legacy `"session"` key storage when the Durable Object starts. New collections and completed packs use Durable Object SQLite tables.

## Validation commands

```powershell
npm run typecheck
npm test
npm audit
npx wrangler deploy --dry-run
```

The repository's test suite covers:

- Static, animated, and video format detection
- Unicode-aware title length validation
- Telegram-compatible pack name generation
- Format grouping
- 429 retry behavior
- Non-retryable Telegram errors
- Network retry behavior
- Timeout retry behavior
