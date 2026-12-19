# First Alert

A Telegram to WhatsApp alert relay for Israeli news channels. It watches a set of Telegram channels, classifies what they post in Hebrew, and publishes one alert to a WhatsApp group only when two different channels report the same event.

There is no live demo: the app is a long running Node process that holds a Telegram connection and a headless WhatsApp Web session, so it runs on a machine you control rather than on a static host.

**Stack:** Node.js 22 · GramJS (Telegram MTProto) · whatsapp-web.js · Google Gemini · Jest · Docker

## Why it needs two sources

A single Telegram channel can miss an alert, post it late, or get a detail wrong. First Alert treats one channel's post as a claim, not a fact:

- An event is published only after at least two distinct configured channels report it. `MIN_CHANNELS_TO_ACT` is fixed at 2 in `src/config.js`, not an environment variable.
- Each field is confirmed separately. The source (the place) and each target area need support from two distinct channels, and a new alert also needs a confirmed target. A field that only one channel mentions is left out rather than guessed.
- Repeated posts from the same channel never count as independent confirmation.

In daily use it has served a WhatsApp group of 70+ subscribers, with about 5 seconds from the Telegram post to the WhatsApp message (measurements from the running instance).

## Pipeline

```
WhatsApp login and exact target group selection
        ↓
Telegram MTProto polling, oldest first
        ↓
Persisted per channel cursors
        ↓
Hybrid classifier: Hebrew rules first, then Gemini intent
        ↓
Event correlation and field level confirmation
        ↓
WhatsApp alert or update, retry aware
        ↓
One target WhatsApp group
```

## What it does

- **Ordered ingestion.** GramJS reads new messages per channel from a persisted cursor, oldest first. A cursor advances only after the processor succeeds and the cursor write succeeds. Empty and non-text messages are skipped and acknowledged.
- **Hybrid classification.** Hebrew blacklist rules reject blocked content before any API call. Gemini then classifies the message as `LAUNCH_REPORT`, `UPDATE_TO_LAST` or `IRRELEVANT`, while deterministic rules extract source, target areas and time and can override the AI category. A message that only names a region is classified without a Gemini call and can still support an open event if it matches exactly one recent incident.
- **Event correlation.** Compatible partial reports merge into one event. Conflicting known sources or disjoint targets stay separate, and an ambiguous partial match is not guessed onto an event. The context window is two minutes of inactivity, and each published event keeps its own verified baseline so a delayed report for an older incident is not compared with a newer, unrelated alert.
- **ETA reconciliation.** Relative times are resolved against the original Telegram timestamp in `Asia/Jerusalem`. Hebrew future durations, singular minutes and fractional hours are supported; elapsed or negated durations are not turned into a future ETA. Conflicting candidates are dropped instead of guessed. Estimates from two or more channels are reconciled: up to three minutes of spread gives a midpoint (two estimates) or a median (three or more), a wider spread gives a range, and midnight crossings are handled.
- **Follow ups.** A published event stays open briefly so later reports can confirm omitted fields or refine the ETA. New information is published only after its own field level confirmation.
- **Deduplication.** Recent publications are used as a baseline for a separate configurable window, so the same incident is not published twice.
- **Retry aware delivery.** Gemini transport or schema failures request a retry instead of being treated as irrelevant. Selected temporary API errors retry up to three attempts with backoff. A failed WhatsApp delivery keeps the pending event and holds the Telegram cursor, and pending deliveries are excluded from context window cleanup.
- **Restart recovery.** Telegram cursors, processor state, the Telegram session and WhatsApp auth default to `./data`. Cursor and processor state are written to a temporary file and renamed, malformed or invalid state fails closed instead of silently starting over, and the saved publication baseline is restored across restarts.
- **WhatsApp lifecycle.** Exact group name matching, legacy auth migration, reconnect scheduling, duplicate initialisation guards, stale client checks, retryable group discovery and shutdown cleanup.

## Stack

| | |
| --- | --- |
| Runtime | Node.js 22 (CI and the Docker image) |
| Telegram | `telegram` (GramJS, a user account client) and `input` |
| WhatsApp | `whatsapp-web.js` 1.34.7 with a local patch, Puppeteer 25.13.0, `qrcode-terminal` |
| AI | `@google/genai`, default model `gemini-3.5-flash-lite`, overridable with `GEMINI_MODEL` |
| Config | `dotenv` |
| Tests | Jest |
| Packaging | Docker, `patch-package` |

The local patch (`patches/whatsapp-web.js+1.34.7.patch`) normalises internal IDs and isolates failures while resolving chats and metadata. `package.json` pins the client's Puppeteer through an `overrides` entry.

Model availability and API access depend on the Google account you deploy with. The unit tests mock Gemini, so they do not prove a live model works.

## Project layout

```
first-alert/
├── src/
│   ├── clients/
│   │   ├── telegram.js               polling, oldest first, per channel cursor
│   │   ├── telegram-cursor-store.js  atomic cursor file
│   │   ├── whatsapp.js               client, group selection, delivery
│   │   ├── whatsapp-helpers.js       formatting and group matching
│   │   └── handlers/ready.js
│   ├── domain/
│   │   ├── event-correlation.js      merging and incident identity
│   │   ├── field-verification.js     two channel support per field
│   │   └── message-evidence.js       evidence extracted from a message
│   ├── infrastructure/
│   │   └── processor-state-file.js   atomic processor state
│   ├── messaging/
│   │   ├── classifier.js             Hebrew rules plus Gemini
│   │   └── processor.js              orchestration and publication
│   ├── utils/logger.js
│   ├── config.js
│   └── index.js                      startup, shutdown, signals
├── tests/                            18 files, 205 test cases
├── patches/whatsapp-web.js+1.34.7.patch
├── .github/workflows/tests.yml
├── Dockerfile
└── .env.example
```

## Configuration

Copy `.env.example` to `.env` and fill it in:

```bash
cp .env.example .env
```

Required:

```env
TELEGRAM_API_ID=your_telegram_api_id
TELEGRAM_API_HASH=your_telegram_api_hash
ALERT_CHANNELS=-1001234567890,-1009876543210
TEST_CHANNELS=
GEMINI_API_KEY=your_gemini_api_key
WHATSAPP_GROUPS=YourExactWhatsAppGroupName
WHATSAPP_INVITE_LINK=https://chat.whatsapp.com/your-invite-code
```

| Setting | Default | Notes |
| --- | --- | --- |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | Model passed to the Google GenAI SDK |
| `GROQ_API_KEY` | _(unset)_ | Optional fallback AI provider: when set, classification falls back to Groq if Gemini fails after retries. Unset keeps the previous behaviour |
| `GROQ_MODEL` | `openai/gpt-oss-20b` | Groq model used for the fallback; requires `GROQ_API_KEY` |
| `LOG_TIME_ZONE` | `Asia/Jerusalem` | Timezone for log timestamps |
| `LAST_PUBLISHED_DEDUP_WINDOW_MINUTES` | `15` | Lifetime of the previous publication baseline, `0` disables it. A non-finite or negative value falls back to `10` |
| `APP_DATA_DIR` | `./data` | Base directory for the default session and auth paths only |
| `TELEGRAM_CURSOR_FILE` | `./data/telegram-cursors.json` | Per channel cursor state |
| `FIRST_ALERT_STATE_FILE` | `./data/processor-state.json` | Pending events and publication baselines |
| `TELEGRAM_SESSION_FILE` | `<APP_DATA_DIR>/telegram_session` | Telegram session file |
| `WHATSAPP_AUTH_PATH` | `<APP_DATA_DIR>/wwebjs_auth` | WhatsApp LocalAuth directory |

A few things the code enforces that are easy to miss:

- `WHATSAPP_GROUPS` takes one exact group name despite the plural name. It is not a comma separated list.
- `TEST_CHANNELS` is not a dry run mode. Those channels are monitored alongside `ALERT_CHANNELS` and can contribute to real publications.
- `WHATSAPP_INVITE_LINK` is appended as text to outgoing messages. The app does not use it to join a group.
- Startup validates that the settings exist and prints what is missing before creating any client. It does not check channel access, credential validity or model availability.
- Changing `APP_DATA_DIR` alone does not move the cursor or state files. Set their paths too.

## Run it

Use Node.js 22 from the repository root:

```bash
npm ci
npm start
```

`npm ci` runs `patch-package` through the `postinstall` script, so do not skip install scripts or dev dependencies on the first install.

On first launch:

1. Scan the WhatsApp QR code with the account that can access the target group.
2. Once WhatsApp is ready and the group is found, complete Telegram login in the terminal: phone number, code, and the two factor password if enabled.
3. For each channel without a saved cursor, the app sets a baseline at the latest message. Existing history is not replayed on first setup; later restarts process the backlog since the saved cursor.

Stop with `Ctrl+C` or `SIGTERM`; both shut the clients down and cancel scheduled WhatsApp reconnects.

## Run it in Docker

```bash
docker build -t first-alert .

# first run, interactive, for the QR code and the Telegram login
docker run --name first-alert --env-file .env -v "$PWD/data:/app/data" -it first-alert

# afterwards, unattended, same mounted state
docker run --name first-alert-service --env-file .env -v "$PWD/data:/app/data" -d first-alert
docker logs -f first-alert-service
```

The image is `node:22-bookworm-slim` with the Chromium runtime libraries, `npm ci` with the patch, then a prune of dev dependencies. Run one instance per state directory: the state files use fixed temporary names and have no cross process locking. Removing a container does not remove its bind mounted `data` directory.

## Tests and CI

```bash
npm test
```

The 205 test cases cover configuration validation and channel list deduplication; cursor recovery, malformed state and atomic writes; deterministic extraction, Gemini failures, Groq fallback classification, and response parsing, and JSON encoded untrusted message content in the prompt; processor state recovery and event id collisions; distinct channel confirmation for alerts and updates; per field corroboration and withheld single channel fields; ETA midpoint, median and range behaviour with midnight crossings; publication baseline expiry; WhatsApp auth migration and exact unique group selection; and the WhatsApp lifecycle.

GitHub Actions (`.github/workflows/tests.yml`) runs on pushes and pull requests to `main`, `master` and `beta`: `npm ci`, an informational report of the full dependency audit, a blocking `npm audit --omit=dev`, a syntax check over `src` and `tests`, the Jest suite, and a Docker build that installs Chrome and runs a Chromium smoke test against the production dependency graph.

A green build does not prove a live authenticated Telegram, Gemini and WhatsApp session.

## Logging

Every line uses one format:

```text
[YYYY-MM-DD HH:mm:ss] [LEVEL] [Subsystem] message and diagnostic fields
```

Timestamps use `LOG_TIME_ZONE`. Levels are `INFO` for normal flow, `WARN` for retries or waiting for more evidence, and `ERROR` for failures. Useful transitions:

- `[Telegram] Received message` records channel, message id, original timestamp and the cursor before processing. `[Telegram] Cursor persisted` confirms the new cursor was saved.
- `[Classifier] ... category=IRRELEVANT | scope=message-by-itself` means the message is not actionable alone; `next_step=check-contextual-follow-up` means it is still checked against open incidents.
- `[Correlation]` says whether a message created an event, merged into one, or was attached as a region only follow up, with the independent channel count and the fields still awaiting confirmation.
- `[Dispatch] action=SEND_NEW_ALERT` or `SEND_UPDATE` marks a delivery attempt, `[WhatsApp][Delivery]` records the destination and the fields sent, and `[Dispatch] outcome=ALERT_DELIVERED` records the successful transition.

Logs include message previews for classification diagnostics but never print Telegram or Gemini credentials. Review message text and group names before sharing logs.

## Limits

- **Not exactly once.** WhatsApp can accept a message before a crash or a failed local state write, so a retry or restart can send a duplicate. There is no provider side idempotency key and no transactional outbox.
- **Confirmation is about channels, not truth.** Two configured channels agreeing does not prove two independent original sources, and corroboration does not make a report official. For safety decisions use official emergency guidance.
- **Short lived evidence.** Ordinary pending events expire after two minutes of inactivity when cleanup runs next.
- **WhatsApp Web compatibility.** The patch touches private WhatsApp Web structures, so revalidate it after any client or web change, and against a real authenticated session.
- **Browser isolation.** The WhatsApp client launches Puppeteer with sandbox disabling flags. Decide where to run it with that in mind.
- **Running a number through automation.** WhatsApp may act against a number that drives a headless session. Use a dedicated number if you plan to keep it running.
- **Dependency audit.** The production dependency graph must pass `npm audit --omit=dev` in CI. The full development graph is reported but does not block, so dev tooling advisories can show up in the CI log.

Never commit `.env`, session data or runtime state. Git and Docker ignore the default sensitive paths; custom paths need their own ignore rules. Back up sessions and state securely, because they contain account access and retained message content.
