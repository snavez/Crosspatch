# Crosspatch game server

This little server is the referee for online games. It holds the secret words, scores the guesses, runs the clocks, and keeps each game alive even when a phone goes to sleep or switches apps. It runs free on Cloudflare (Workers + Durable Objects).

## One-time setup (about 10 minutes)

1. **Cloudflare account**: sign up free at https://dash.cloudflare.com/sign-up and confirm your email.
2. **Node.js**: open PowerShell and run `node -v`. If it says v20 or newer, you're set. Otherwise install the LTS version from https://nodejs.org.
3. **Go to this folder** in PowerShell:
   ```
   cd D:\Coding\Crosspatch\server
   ```
4. **Log in** (a browser window opens; click Allow):
   ```
   npx wrangler login
   ```
5. **Deploy**:
   ```
   npx wrangler deploy
   ```
   If it asks you to choose a `workers.dev` subdomain, pick any name you like (for example your name).
   At the end it prints your server's address, something like `https://crosspatch.yourname.workers.dev`.
6. **Check it**: open that address in a browser. It should say "Crosspatch server is running."
7. **Connect the game**: give Claude the address, or open `index.html`, find the line `const SERVER="";` and put the address between the quotes. Then upload `index.html` to GitHub as usual.

## Updating the server later

After any change to the files in `src`, run `npx wrangler deploy` again from this folder.

## Files

- `src/worker.js`: the Cloudflare entry point (one "GameRoom" per game code).
- `src/room.js`: the game rules and referee.
- `src/words.js`: answer words and the spelling dictionary.
- `wrangler.jsonc`: Cloudflare settings.
- `test/room.test.mjs`: run `node test/room.test.mjs` to check the rules still work.

## Discord

The server also signs players in for the Discord version (see `../DISCORD.md`). It needs two secrets, set once with `npx wrangler secret put DISCORD_CLIENT_ID` and `npx wrangler secret put DISCORD_CLIENT_SECRET`, then `npx wrangler deploy`. Without them everything else still works; only Discord sign-in is off.
