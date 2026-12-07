# Crosspatch

A head-to-head word duel on a crossword grid. Two players race to crack five hidden words that cross each other in a grid.

**Play:** https://snavez.github.io/Crosspatch

## How it works

- Five hidden 5-letter words: three across and two down. Each down word crosses all three across words.
- Players take turns guessing any word. You get full feedback on your own guess: teal (bold edge) for the right letter in the right spot, orange (dashed edge) for a letter elsewhere in the word, dark (faint edge) for a letter not in it.
- **Only teals are shared.** They land on the common board for both players. Your oranges, darks, and even the word you guessed stay private, so a good guess can help your opponent too.
- Solve a word to score it. **First to three wins.** After that you can keep going to crack the rest for the final tally, or reveal the answers.

## Co-op mode

Instead of racing, the two of you work together to clear the whole board from one shared pool of turns: 16 on Normal (where you also see each other's guesses), 12 on Challenging and 10 on Insane (where you only see each other's teals). The pool is always even, so each player gets the same number of turns. Clearing it in 5 would be a perfect game.

When your partner guesses a word without solving it, your view jumps to that word so you can see their result, unless your typing row is already full. Anything you had half-typed is kept for when you switch back. (Online, this works on Normal only: on Challenging and Insane the server doesn't say which word your partner guessed.)

## Ways to play

- **Online:** invite someone with a link (Signal, SMS, email…). They see who's challenging them and the game settings, then choose "I accept!" or "Not on your nelly!".
- **Easy / hard bot:** play against the computer. The bot only uses the shared board and its own feedback.
- **Pass & play:** two people, one phone.
- **In Discord:** Crosspatch also runs as a Discord Activity in any Discord chat, DM or call. Everyone in the Activity shares one game: the first person starts it, the next one in accepts, and players sign in with Discord (no codes or links). Set-up steps are in `DISCORD.md`.

## Settings

- **Game** (chosen by whoever creates the game): spelling (UK/NZ or US), timer (off, 60 s or 20 s a turn, or a 3-minute blitz chess clock), difficulty (Normal; Challenging, where each result shows for 6 seconds; Insane, where unsolved teals also vanish 30 seconds after they are found), and who starts.
- **Personal** (saved in each browser, not shared with your opponent): lock in teal letters (off by default), light or dark theme, buzz on your turn (Android).

## How it's built

- `index.html`: the whole game in one self-contained page, served by GitHub Pages. Bots and pass & play run entirely in the browser.
- `server/`: a small Cloudflare Worker with one Durable Object per game. For online games it's the referee: it holds the secret words, scores guesses, runs the clocks, and sends each player only what they're allowed to see. Phones connect by WebSocket and reconnect automatically after switching apps or sleeping. See `server/README.md` to deploy.
- `discord-sdk.js`: Discord's Embedded App SDK, bundled into one file (Discord blocks outside addresses, so it can't come from a CDN). Only loaded inside Discord.
- `fonts/`: Libre Franklin, served from this site for the same reason.
- Words: about 2,000 common answer words (no plurals or -ed forms), with guesses checked against the SCOWL spell-checker word lists (UK and US).

## Updating

- **Game page:** edit `index.html` and commit; GitHub Pages republishes within a minute or two.
- **Server:** from `server/`, run `npx wrangler deploy`.
- **Tests:** `node server/test/room.test.mjs` checks the server's game rules.
