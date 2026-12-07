# Inkcast

A 1v1 sorcerer duel where every spell is a drawing. A Raspberry Pi runs the game and shows the 3D
arena on the TV; each player uses their phone as a wand.

## How a duel plays

- Two sorcerers stand on floating pedestals and take turns.
- **Attack:** your phone shows a blank canvas and an ink meter. Draw anything; every stroke spends ink.
  A faint outline shows where your rival is standing. Tap **Cast!**, or the 30-second timer casts for you.
- On the TV your drawing is traced to life in light in front of you, then flies at your rival.
- **Defend:** when a spell flies at you, your phone shows it and you have **2 seconds** to draw a shield
  (blocks every part of the spell it touches) and hold ◀ ▶ to move on your pedestal. Shields use the same ink.
- Damage = the spell ink that touches your body. 1 ink = 1 HP. HP is 60, which is 60% of a full ink tank (100).
- At the start of each of your turns (after your first), your ink grows by 75%, or by at least 20.
  It never refills past 100.

### Power-ups

Cooldowns count turns, where a turn is one spell cast by either player. Every power-up starts the match ready.

| Power-up | When | Effect | Recharge |
| --- | --- | --- | --- |
| Instant | Toggle before Cast | Your rival gets 25% less time to react (1.5 s instead of 2 s) | every turn |
| Mirror | Toggle before Cast | A free copy of your spell, reflected across the centre line | every turn |
| Ultra Block | While a spell flies at you | A wall over the whole lane: no damage, no ink | 9 turns |
| Time Freeze | While a spell flies at you | The spell stops for 6 s; keep moving and drawing your shield | 6 turns |

A mirrored copy never counts twice: where it lands on the original drawing it deals no extra damage.
- First sorcerer to 0 HP loses. Both phones tap **Rematch** to go again; the other player opens.

## Run it

Needs Node.js 18 or later.

```sh
npm install
npm start
```

- TV: open `http://localhost:3000/tv` on the Pi (press **F** for fullscreen, **R** to return to the lobby).
- Phones: scan the QR code on the TV, or open the address it shows. Phones must be on the same Wi-Fi as the Pi.

`?q=low` on the TV address lowers render resolution and particle count for slower Pis.
If the QR code shows the wrong address (several network interfaces), start with `PUBLIC_HOST=192.168.x.y npm start`.

## Raspberry Pi setup

Intended for a Raspberry Pi 4 or 5 with Raspberry Pi OS (desktop), connected to the TV over HDMI. Not yet tried on real Pi hardware.

```sh
sudo apt install -y nodejs npm chromium-browser   # or install Node 20 from NodeSource
git clone <this repo> /home/pi/inkcast && cd /home/pi/inkcast && npm install

# Start the server at boot
sudo cp pi/inkcast.service /etc/systemd/system/
sudo systemctl enable --now inkcast

# Open the TV view at login (labwc / Wayland, Bookworm and later)
mkdir -p ~/.config/labwc && echo "/home/pi/inkcast/pi/kiosk.sh &" >> ~/.config/labwc/autostart
# (older X11 / LXDE images: add "@/home/pi/inkcast/pi/kiosk.sh" to ~/.config/lxsession/LXDE-pi/autostart)
```

## Code

| Path | Purpose |
| --- | --- |
| `public/shared/rules.js` | All tuning (ink, damage, timings, sizes), coordinate mapping, ink and hit maths. Shared by server, phones and TV. |
| `server/game.js` | Authoritative duel: lobby, turns, ink, shields, movement, impact resolution, rematch |
| `server/server.js` | HTTP static server, WebSockets, QR code for joining |
| `public/phone/` | Wand controller: drawing canvas, ink meter, shield and dodge controls |
| `public/tv/` | 3D arena (three.js): `scene.js` world and particles, `wizard.js` sorcerers, `spell.js` spell and shield effects, `tv.js` camera, HUD and flow |
| `pi/` | systemd unit and Chromium kiosk launcher |

How hits work: the phone canvas is a square slice across the duel lane (4.4 × 4.4 units). Spells fly
straight, so where you draw on your canvas is where the spell arrives. The defender's canvas is
mirrored, because they face the other way. At impact each point of the spell is checked: if a shield
stroke touches it, it is blocked; otherwise if it overlaps the defender's body (robe, head, hat), its
ink becomes damage.
