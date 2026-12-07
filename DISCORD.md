# Crosspatch in Discord

Crosspatch runs as a Discord **Activity**: the same game page, opened inside any Discord chat, DM or voice call. The page notices it's inside Discord and switches to Discord mode:

- Players sign in with Discord (no names to type, no invite links or codes).
- Everyone in one Activity shares one game room, for **2 to 5 players**. The first person to start a game is the host. Anyone else who opens Crosspatch there sees the invitation and joins. The host taps **Start** once at least two are in (it starts by itself when all 5 seats fill). Anyone who arrives after the start can play a bot meanwhile.
- After a game, any player can start the next one in the same chat.
- Games with 3 or more players (Discord only: invite-link games on the website stay two-player):
  - Turns go round the table. You're always blue on your own screen; everyone else keeps one colour all game (red, green, purple, gold, rose, in seat order).
  - **Battle:** you win once nobody can catch you (with two players that's the usual first to three). If the board fills first, most words wins; a tie goes to whoever uncovered the most teals, and if that's level too, it's a shared win.
  - **Co-op:** the shared turn pool splits evenly: Normal 16 / 15 / 16 / 15, Challenging 12 / 12 / 12 / 10, Insane 10 / 9 / 8 / 10 turns for 2 / 3 / 4 / 5 players.
  - Blitz: running out of time puts you out of the game, and the others play on.
  - If someone leaves, their turn is skipped after a minute.
  - Between games, the host changes the settings (no accept/decline round).
- **Max Participants:** in the Developer Portal (Activities → Settings), set this to at least 5, or a third player can't open the Activity.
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
