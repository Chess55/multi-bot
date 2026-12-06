# Bot-Baileys-AI

Multi-session WhatsApp bot with plugin architecture, media download capabilities, and MongoDB database using Prisma ORM.

## Features

- ✅ **Multi-session support**: Manage multiple WhatsApp sessions simultaneously
- ✅ **Plugin architecture**: Modular command system with category-based organization
- ✅ **Media downloads**: Download content from Instagram, TikTok, YouTube
- ✅ **Sticker creation**: Convert images/videos to WhatsApp stickers
- ✅ **MongoDB database**: Store session data using Prisma ORM
- ✅ **Auto-reconnection**: Automatically reconnect when connection is lost
- ✅ **Session management**: Create, list, and disconnect sessions via commands
- ✅ **TypeScript**: Fully typed with TypeScript for better development experience
- ✅ **Modified Baileys**: Using Baileys fork with button support

## Prerequisites

- Node.js (v18 or higher)
- MongoDB database
- pnpm (recommended) or npm/yarn
- gallery-dl for gallery URL sticker generation (`python -m pip install -U gallery-dl`)

## Installation

1. **Clone the repository**
   ```bash
   git clone <repository-url>
   cd Bot-Baileys-AI
   ```

2. **Install dependencies**
   ```bash
   pnpm install
   ```

3. **Configure environment variables**
   ```bash
   cp .env.example .env
   ```
   
   Edit `.env` and set your MongoDB connection string:
   ```
   DATABASE_URL="mongodb://username:password@localhost:27017/bot_baileys?authSource=admin"
   ```

4. **Set up the database**
   ```bash
   # Generate Prisma client
   pnpm prisma:generate
   
   # Run database migrations
   pnpm prisma:migrate
   ```

## Usage

### Starting the bot (loads ALL sessions from DB)

The bot always reads every saved session from the database and reconnects them.
Use this for both development and production.

```bash
# Development with hot reload (loads all sessions)
pnpm dev

# Production (loads all sessions)
pnpm start
```

### Pairing a new session (dev or prod)

Use these scripts only when you want to add / re-pair a session.
All other sessions in the DB will still be loaded.

```bash
# Development: pair a new session while keeping hot reload
pnpm dev:new -- --session=my-session-id

# Production: pair a new session
pnpm start:new -- --session=my-session-id
```

The bot will display a QR code in the terminal. Scan it with WhatsApp to authenticate.

### Force clear session

To wipe the auth data and re-pair a session from scratch:

```bash
pnpm dev:new -- --session=my-session-id --force-clear
pnpm start:new -- --session=my-session-id --force-clear
```

> Note: `--force-clear` only affects the target `--session=<id>`. Other
> sessions loaded from the database are left untouched.

### Excluding sessions from auto-load (env vars)

Use these env vars to filter which sessions are loaded from the database
on startup. Useful for production Docker where you don't want the `dev`
session to be running.

```env
# Skip these session ids (comma-separated)
EXCLUDE_SESSIONS=dev

# Or only load these session ids (overrides EXCLUDE_SESSIONS)
INCLUDE_SESSIONS=guest_0e7068f5a47ae192,guest_e530143ebb939b26
```

Leave both unset to load every session stored in the database. Nothing is
filtered by default — the Docker image no longer bakes in a value.

The `pnpm dev:dev` / `start:dev` scripts (with `--only`) bypass this
filter and run a single session in isolation — use those for local
development or a separate dev container.

### Running ONLY a specific session (ignore the rest)

Use `--only` to bypass DB loading and run just one session. Other saved
sessions in the database will NOT be loaded. This is useful for isolating
a single dev session without interference from prod / other sessions.

```bash
# Development: run ONLY the 'dev' session, hot reload, others ignored
pnpm dev:dev

# Production: run ONLY the 'dev' session, others ignored
pnpm start:dev

# Or combine with another session id
pnpm dev:new -- --session=staging --only
```

> First run of `dev:dev` will show a QR code for the `dev` session.
> After successful pairing, the `authData` is saved to the DB, so
> subsequent runs reconnect automatically (still in --only mode).

## Available Commands

### Basic Commands
- `!ping` / `!p` - Test bot response
- `!help` / `!h` / `!menu` - Show available commands
- `!status` / `!s` - Check bot status

### Media Commands
- `!ig <url>` - Download Instagram content
- `!tiktok <url>` - Download TikTok video
- `!yt <url>` - Download YouTube video
- `!sticker` - Convert image/video to sticker (reply to media)
- `!vv` / `!viewonce` - Save a view-once photo/video (reply to it)
- `!autovv [on|off]` - Automatically save and re-send incoming view-once media
- `!antidelete [on|off]` - Recover messages that were deleted for everyone
- `!deleted [count]` - List recently recovered deleted messages

> **View-once:** WhatsApp only fans view-once media out to Android companions.
> This bot therefore announces itself as an Android companion on **every
> connection** (the platform is derived from the browser tuple at login, not
> just while pairing), using the `davexbaileys` fork — the same library
> adevosxbot uses. Confirmed working on an Android-paired session; sessions
> paired as web/iPhone still receive only an empty stub, so re-pair them with
> `--force-clear`. Set `WA_BROWSER=windows` to opt out. `.vv` also asks the
> phone to resend and reuses the sender copy when WhatsApp delivers one.
> Experimental: some Business accounts reject Android pairing.
- `!gdlsticker <url/query> [pack|author] [-full|-cropped|-default] [-i nomor]` - Create sticker from gallery-dl supported URL or a plain keyword like `kucing`

> **Anti-delete:** while the bot is connected it keeps the last 24 hours of
> messages in memory (metadata + text, not the media itself). When someone
> deletes a message for everyone, the bot saves the content to
> `data/deleted-messages.json` (and any media to `deleted_media/`) and sends a
> report — sender, chat, original timestamp, and the deleted text or media —
> to the bot account's own **Message yourself** chat. Only messages the bot
> actually received can be recovered; deletions that happen while it is
> offline, or more than 24 hours after the message was sent, cannot. Turn it
> off per account with `.antidelete off`; `.deleted` lists what was saved.

AI mode can also create stickers from gallery/image URLs or keywords through the `gallery_dl_sticker` tool when the user asks naturally, for example: `jadiin stiker kucing` or `jadiin stiker dari <url>`.

### Session Commands (Admin Only)
- `!create_session <id>` / `!cs <id>` - Create new session
- `!list_sessions` / `!ls` - List all active sessions
- `!disconnect_session <id>` / `!ds <id>` - Disconnect a session

## Project Structure

```
Bot-Baileys-AI/
├── prisma/
│   └── schema.prisma              # Prisma database schema
├── src/
│   ├── bot/
│   │   ├── autoDownload.ts        # Auto-download handler
│   │   └── botHandler.ts          # Bot message and event handler
│   ├── database/
│   │   └── prisma.ts              # Prisma client configuration
│   ├── plugins/
│   │   ├── basic/                 # Basic command plugins
│   │   │   ├── help.ts
│   │   │   ├── ping.ts
│   │   │   └── status.ts
│   │   ├── media/                 # Media download plugins
│   │   │   ├── instagram.ts
│   │   │   ├── sticker.ts
│   │   │   ├── tiktok.ts
│   │   │   └── youtube.ts
│   │   ├── session/               # Session management plugins
│   │   ├── pluginManager.ts       # Plugin loader and executor
│   │   └── README.md              # Plugin system documentation
│   ├── session/
│   │   ├── authStateDB.ts         # Auth state database management
│   │   ├── sessionHelper.ts       # Session helper functions
│   │   └── sessionManager.ts      # Multi-session management
│   ├── types/                     # TypeScript type definitions
│   └── index.ts                   # Main entry point
├── .env.example                   # Environment variables example
├── package.json                   # Project dependencies
├── tsconfig.json                  # TypeScript configuration
└── README.md                      # This file
```

## Database Schema

The bot uses these main tables:

- **Session**: Stores WhatsApp session information and auth state
- **Message**: Stores all messages sent/received
- **BotConfig**: Stores bot configuration settings

## Plugin System

The bot uses a modular plugin system that allows easy extension of functionality. Plugins are organized by category:

- **basic**: Core utility commands (ping, help, status)
- **media**: Media download and processing commands
- **session**: Session management commands

### Adding a New Plugin

1. Create a new file in the appropriate category folder (e.g., `src/plugins/basic/mycommand.ts`)
2. Implement the `CommandModule` interface
3. The plugin will be automatically loaded on bot restart

See `src/plugins/README.md` for detailed plugin development guide.

## Development

### Build the project
```bash
pnpm build
```

### Run in production
```bash
pnpm start
```

### Type checking
```bash
pnpm type-check
```

### Open Prisma Studio (database GUI)
```bash
pnpm prisma:studio
```

## Deploying to Railway

The repo ships a `Dockerfile` and `railway.json`, so Railway builds the
container as-is.

1. **New project → Deploy from GitHub repo** (`Maxorleans55/multi-bot`).
2. **Variables** — at minimum:
   ```env
   DATABASE_URL=<your MongoDB Atlas connection string>
   OWNER_NUMBERS=234...@s.whatsapp.net
   PREFIXES=!,.,#,/
   # AI provider, as needed (AI_PROVIDER + the matching *_API_KEY / *_MODEL)
   ```
   Do **not** set `INCLUDE_SESSIONS` unless you want to load only some
   sessions. Leaving it unset loads every session in the database.
3. **Volume** — add one mounted at `/app/data`. That single volume keeps
   `deleted-messages.json`, the settings files, `data/media/` (recovered
   media) and `data/view-once-media/`.
4. **Replicas: 1.** Several replicas would open several WhatsApp sockets with
   the same credentials and fight over the connection.
5. **Stop the local bot before the first deploy.** Two processes using the
   same paired session will conflict (stream error 440) and one gets logged
   out. The Railway instance takes over the existing sessions because it uses
   the same `DATABASE_URL` — no re-pairing needed.
6. First deploy runs `prisma db push` automatically (`preDeployCommand`);
   the app itself listens on `$PORT` and passes the `/` health check.

To pair a new session on the server, open the dashboard, create a session, and
scan the QR URL it returns. `WA_BROWSER` needs no value — Android is the
default.

## Technology Stack

- **Baileys**: WhatsApp Web API library (modified fork with button support)
- **Prisma**: Type-safe ORM for MongoDB
- **TypeScript**: Type-safe JavaScript
- **pino**: Fast JSON logger
- **nexo-aio-downloader**: All-in-one media downloader
- **@tobyg74/tiktok-api-dl**: TikTok video downloader
- **gallery-dl**: Gallery/image downloader for AI sticker creation
- **wa-sticker-formatter**: WhatsApp sticker creation
- **link-preview-js**: Link preview generation

## Troubleshooting

### Connection issues
- Make sure your MongoDB database is running
- Check your DATABASE_URL in `.env`
- Ensure your firewall allows MongoDB connections

### Session not connecting
- Use `--force-clear` flag to reset the session
- Re-scan the QR code
- Check the session ID is valid

### Plugin not loading
- Ensure the plugin file is in the correct category folder
- Check that the plugin implements the correct interface
- Restart the bot to reload plugins

### Media download errors
- Verify the URL is correct and accessible
- Some platforms may have rate limits or require authentication
- Check console logs for specific error messages

### gallery-dl sticker errors
- Install gallery-dl locally with `python -m pip install -U gallery-dl`
- If the binary is not in PATH, set `GALLERY_DL_BIN` in `.env`
- Keyword search uses `GALLERY_DL_SEARCH_TEMPLATE`; the default is Pinterest search via gallery-dl
- For sites that require login, export cookies to a `cookies.txt` file and set `GALLERY_DL_COOKIES`

### Database errors
- Run `pnpm prisma:migrate` to ensure schema is up to date
- Check database permissions
- Verify MongoDB is running

## License

ISC

## Contributing

Contributions are welcome! Please feel free to submit a Pull Request.
