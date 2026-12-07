# Crosspatch in Discord

Crosspatch runs as a Discord **Activity**: the same game page, opened inside any Discord chat, DM or voice call. The page notices it's inside Discord and switches to Discord mode:

- Players sign in with Discord (no names to type, no invite links or codes).
- Everyone in one Activity shares one game room. The first person to start a game waits; the next person to open Crosspatch there sees "X has challenged you to a duel!" (or "wants to team up") and accepts. Anyone after that is told a game is in progress and can play a bot meanwhile.
- After a game, either player can start the next one in the same chat.
- Rejoining works from any device, because your seat is tied to your Discord account.
- Bots work as usual. Pass & play is hidden in Discord, since everyone has their own screen.

## One-time setup (about 20 minutes)

### 1. Create the Discord app
1. In Discord: **User Settings → Advanced → Developer Mode**: turn it on.
2. Go to https://discord.com/developers/applications and click **New Application**. Name it Crosspatch.
3. **Installation**: tick both **User Install** and **Guild Install**.
4. **OAuth2 → Redirects**: add `https://127.0.0.1` (Discord requires one; it isn't used).
5. **Activities → Settings**: turn on **Enable Activities**. Tick the platforms you want (Web, iOS, Android).
6. **Activities → URL Mappings**: add these two, **in this order** (the longer prefix must come first):

   | Prefix | Target |
   |---|---|
   | `/api` | `crosspatch.snavez.workers.dev` |
   | `/` | `snavez.github.io/Crosspatch` |

   No `https://` in the targets.

### 2. Give the server the app's ID and secret
From **OAuth2** in the Developer Portal, copy the **Client ID** and reset/copy the **Client Secret**. Then in PowerShell:

```
cd D:\Coding\Crosspatch\server
npx wrangler secret put DISCORD_CLIENT_ID
npx wrangler secret put DISCORD_CLIENT_SECRET
npx wrangler deploy
```

Each `secret put` asks you to paste the value. The secret never goes in the code or on GitHub.

Check it: open https://crosspatch.snavez.workers.dev/discord/config in a browser. It should show your Client ID.

### 3. Try it
In any chat or DM, click the **Apps** button by the message box (or type `/launch`) and pick Crosspatch. In a voice call, use the rocket icon. Others join from the message Discord posts in the chat.

## Who can play it

Until Discord verifies the app, only these people can launch it, and only in servers with fewer than 25 members:

- Members of the app's developer team (up to 100), or
- **App Testers** (up to 50): add them in the Developer Portal. Each one accepts the email invite, then turns on **User Settings → Advanced → Application Test Mode** and pastes in the Application ID.

To let anyone play, the app needs Discord's verification and then Discovery turned on (Developer Portal → Discovery).

## If something goes wrong

- **"Couldn't connect to Discord: The game server hasn't been given this Discord app's ID yet"**: step 2 hasn't been done, or the server wasn't redeployed after it.
- **Blank screen**: check the URL mappings (order, no `https://`).
- **Fonts look plain, or anything fails to load**: Discord blocks any address that isn't in the URL mappings. Everything the page needs is served from this site or the game server, so it should only happen if a new outside link is added to `index.html`.
