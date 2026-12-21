# Sky Runner multiplayer relay

One small Node program that does both jobs on one address:

- serves the built game (the `dist` folder), so players open the relay's address in their browser;
- relays player positions between everyone in the same room, over a WebSocket at `/ws`.

The relay does not simulate anything. Each player's game is in charge of its own character or car and sends
about 15 updates a second; the relay checks each update (size, rate, number ranges) and passes it on to the
rest of the room. Rooms hold 8 players by default.

## Run it on your computer

```
npm run build:host          # in the game folder: builds dist/
cd server
npm install
npm start                   # http://localhost:8080
```

Open `http://localhost:8080`, choose **Multiplayer** (or press **O**) in the menu, pick a name and a room code,
and press **Join room**. Friends on the same network open `http://<your computer's IP>:8080` and join the
same code.

## Put it online

Any host that runs Node 18+ and allows WebSockets works (Render, Railway, Fly.io, a small VPS):

1. Upload the game folder (with `dist/` built) or build it on the host with `npm run build:host`.
2. Start command: `node server/relay.mjs` (it reads the `PORT` the host gives it).
3. Open the host's `https://` address. The game connects to `wss://` on the same address by itself.

Settings (environment variables): `PORT` (default 8080), `GAME_DIR` (default `../dist`),
`MAX_ROOM` players per room (default 8), `MAX_ROOMS` (default 500). `GET /health` answers `ok <rooms>`.

## Limits and safety

- Messages over 512 bytes close that player's connection; more than 40 messages a second are dropped.
- Names are cut to 16 letters, digits, spaces and `_ . -`; the game shows them as plain text.
- Positions and other numbers are clamped to sane ranges before they are passed on.
- The server only serves files inside `GAME_DIR`.
- Players are trusted with their own position (no anti-cheat): fine for free roam with friends, not for
  ranked races.
