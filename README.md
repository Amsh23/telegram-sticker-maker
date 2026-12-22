# Telegram Sticker Maker Bot

A production-oriented Telegram bot built with **Cloudflare Workers** and **Durable Objects**. It collects forwarded Telegram stickers, persists collection state, creates Telegram sticker sets, and keeps a history of completed packs.

## Current implementation status

This README describes the implementation in the current repository. The bot does not use a simplified demo flow: collection state, completed packs, update deduplication, alarm recovery, and partial pack creation recovery are implemented in Durable Object storage.

The repository has not performed a live Telegram staging test. Mixed-format compatibility is therefore handled conservatively: the bot creates one pack per sticker format rather than claiming that Telegram permits mixed formats in one set.

## Features

### Collection

- Accepts forwarded regular stickers.
- Supports static (`WEBP`), animated (`TGS`), and video (`WEBM`) sticker formats.
- Detects formats from Telegram's `is_animated` and `is_video` fields.
- Rejects mask and custom emoji sticker types.
- Prevents duplicate stickers using `file_unique_id`.
- Enforces a 120-sticker limit per format.
- Resets a 10-second inactivity timer whenever a sticker is added.
- Automatically finalizes after ten seconds of inactivity.
- Supports manual `/done` finalization.
- Supports `/cancel`.

### Pack management

- Uses one collection with a user-defined title.
- Creates one pack per format when a collection contains mixed formats.
- Keeps a completed pack history in Durable Object storage.
- Stores the Telegram pack name, title, format, count, and link.
- Resumes partial pack creation using `getStickerSet`.
- Reconciles already-added stickers before continuing.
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
| `/done` | Finalize the current collection immediately |
| `/cancel` | Cancel collection while it is not being created |
| `/count` | Show collected sticker statistics |
| `/mypacks` | Show previously completed packs |
| `/help` | Show instructions |
| `/settings` | Show current interface and collection settings |
| `/status` | Show current collection status |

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

## Sticker format behavior

The official Bot API defines:

- `static` for `.WEBP` or `.PNG`
- `animated` for `.TGS`
- `video` for `.WEBM`

The bot identifies the format using the sticker object:

- `is_video` → `video`
- `is_animated` → `animated`
- otherwise → `static`

### Mixed-format limitation

The current official Bot API documentation does not conclusively state whether one sticker set may contain multiple formats. To avoid falsely claiming unsupported behavior, this project uses a conservative policy:

- A collection containing only one format creates one pack.
- A mixed-format collection creates one pack per format.
- The smallest practical number of packs is used.
- The user receives all pack links in one completion message.

Before relying on mixed-format sets, perform a live staging test with a dedicated Telegram bot and test stickers.

## Reliability and recovery

### Update deduplication

Telegram webhook updates are keyed by `update_id`. Repeated delivery is ignored after the update is processed.

### Partial creation recovery

Before creating a pack:

1. The generated pack name is stored.
2. `getStickerSet` checks whether the pack already exists.
3. Existing stickers are reconciled by `file_unique_id`.
4. Missing stickers are added one at a time.
5. Creation progress is persisted after each successful add.

This allows the bot to resume after Worker interruption or a lost Telegram response.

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
```

`BOT_TOKEN` and `WEBHOOK_SECRET` must be treated as secrets. `BOT_USERNAME` is the bot username without `@`.

The Worker uses only:

- `BOT_TOKEN`
- `BOT_USERNAME`
- `WEBHOOK_SECRET`
- `SESSIONS` Durable Object binding

`WORKER_URL` is used only by `setup-webhook.ps1` and is not a Worker binding.

## Cloudflare deployment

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
5. Wait ten seconds or send `/done`.
6. Open the returned `t.me/addstickers/...` link.
7. Use `/mypacks` to view completed packs.

## Limitations

- Only regular stickers are supported.
- Mask stickers and custom emoji stickers are rejected.
- Telegram's official API documentation does not conclusively verify mixed-format set compatibility; the implementation uses one pack per format.
- A live Telegram staging test is required before claiming mixed-format support.
- A Telegram sticker set can contain at most 120 regular stickers per format in this bot's collection policy.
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
