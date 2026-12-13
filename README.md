# The Sorcerer's Duel

A 1v1 sorcerer duel where every spell is a drawing. A Raspberry Pi runs the game and shows the 3D
arena on the TV; each player uses their phone as a wand.

## How a duel plays

Real time, no turns. Both sorcerers stand still on their pedestals and cast whenever they like.

- **Mana** refills at a steady rate (`MANA_REGEN_PER_SEC`, up to `MANA_MAX`). Every stroke you draw spends it.
- **Cast:** the whole drawing appears in front of you, then leaves like a roller coaster: each piece
  departs in drawing order and keeps its place in the drawing, so it streams down the lane as a train.
- Every piece is judged on its own when it reaches your rival: **blocked** by their shield, **hit** if it
  reaches their body's hitbox (a big box, `HITBOX`), or **missed**. Pieces from the two players that
  meet in the air **dissipate**. A spell's damage is split evenly across its pieces.
- **Shield:** a small round shield that costs nothing and is up whenever you hold it there.
- HP is 60. First to 0 loses (both at once is a draw). The winner's final spell blasts the loser's
  tower apart and turns them to ash, then a results card shows the round's numbers. Both phones tap
  **Again** for a rematch.

The TV is split down the middle, one half per player. Each half has its own camera director with two
shots: the defence view over its player's shoulder whenever something is coming at them (the
rival drawing, or a rival spell in the air), and their own wizard face on the rest of the time. All sound is synthesized live
(`shared/audio.js`): the TV plays the arena, the phones play what you feel in your hand.

### Wand controls

**Camera mode** (needs HTTPS, see below): the camera starts when you tap **Ready**. Prop the phone up
facing you and hold both hands up; your tracked hands are drawn over the picture.

| Hand | Pose | Does |
| --- | --- | --- |
| Right | Pointing (index out, other fingers curled) | Draws with your fingertip |
| Right | Open (all five fingers out) | Casts |
| Right | Anything else (fist, pinch…) | Lifts the pen |
| Left | Visible | Your shield follows your palm |

A pose has to hold for a few frames before it acts, and the fingertip is smoothed. Tracking runs on the phone; only stroke points, cast
events and the shield position are sent, never video. If tracking is slow the camera resolution drops
(640×480 → 480×360 → 320×240) before anything else.

**Touch / mouse / keyboard** (when there is no camera): one finger or the mouse draws; a second
finger or a right-drag moves the shield; a quick **double tap** or **Space** casts; **W A S D** or the
arrow keys move the shield; **C** clears, **Z** undoes. The phone shows no buttons during a duel.

All tuning lives in `public/shared/rules.js`.

## Run it

Needs Node.js 18 or later. Everything (three.js, the MediaPipe hand tracker and its model) is served
from the Pi, so no internet is needed once `npm install` has run.

```sh
npm install
tools/make-certs.sh     # once: HTTPS certificates so phones may use the camera (needs openssl)
npm start
```

- TV: open `http://localhost:3000/tv` on the Pi (press **F** for fullscreen, **R** to return to the lobby).
- Phones: scan the QR code on the TV, or open the address it shows. Phones must be on the same Wi-Fi as the Pi.

`?q=low` on the TV address lowers render resolution and particle count for slower Pis.
If the QR code shows the wrong address (several network interfaces), start with `PUBLIC_HOST=192.168.x.y npm start`.

### HTTPS and phone setup (camera mode)

Phones only allow the camera on secure (HTTPS) pages. `tools/make-certs.sh` creates a small
certificate authority of your own (`certs/ca.crt`) and a certificate for the Pi signed by it. The game
then also runs on `https://<pi>:3443`. The QR code points at `http://<pi>:3000/`, which is a setup page:
on a phone that already trusts the certificate it forwards straight into the game; otherwise it shows
these steps. Each phone does them once.

**iPhone / iPad**
1. Scan the TV's code and open the page in **Safari**. Tap **Download certificate** → **Allow** → **Close**.
2. **Settings** → **Profile Downloaded** (or **General → VPN & Device Management**) → **Sorcerers Duel Local CA** → **Install** → passcode → **Install**.
3. **Settings → General → About → Certificate Trust Settings** → switch on **Sorcerers Duel Local CA** → **Continue**.
   (Certificates made before the rename are called **Inkcast Local CA**.)
4. Back on the setup page tap **Play with camera**, tap **Ready** in the game, and allow the camera.

**Android**
1. Scan the TV's code in **Chrome**. Tap **Download certificate** (if Chrome says it can't install it, it is still saved to Downloads).
2. **Settings** → search **CA certificate** (usually **Security & privacy → More security settings → Encryption & credentials → Install a certificate → CA certificate**) → **Install anyway** → PIN → pick `sorcerers-duel-ca.crt`.
3. Back on the setup page tap **Play with camera**, tap **Ready**, and allow the camera.

If the Pi's IP address changes, run `tools/make-certs.sh` again and restart; the authority is kept, so
phones don't need to repeat the steps. Giving the Pi a fixed address in your router avoids this. The
private keys stay in `certs/` (not committed). Without certificates the game still runs on HTTP with
touch controls; `http://<pi>:3000/play` always opens the touch-only wand.

## Raspberry Pi setup

Intended for a Raspberry Pi 4 or 5 with Raspberry Pi OS (desktop), connected to the TV over HDMI. Not yet tried on real Pi hardware.

```sh
sudo apt install -y nodejs npm chromium-browser   # or install Node 20 from NodeSource
git clone <this repo> /home/pi/sorcerers-duel && cd /home/pi/sorcerers-duel && npm install
tools/make-certs.sh                                # HTTPS for camera mode (see above)

# Start the server at boot
sudo cp pi/sorcerers-duel.service /etc/systemd/system/
sudo systemctl enable --now sorcerers-duel

# Open the TV view at login (labwc / Wayland, Bookworm and later)
mkdir -p ~/.config/labwc && echo "/home/pi/sorcerers-duel/pi/kiosk.sh &" >> ~/.config/labwc/autostart
# (older X11 / LXDE images: add "@/home/pi/sorcerers-duel/pi/kiosk.sh" to ~/.config/lxsession/LXDE-pi/autostart)
```

The kiosk browser is started with autoplay allowed, so the TV's sound plays without a tap.

Installed under the old name (`/home/pi/inkcast`, `inkcast.service`)? Either keep that folder and
edit `WorkingDirectory` in the new unit file to match, or move the folder; then
`sudo systemctl disable --now inkcast` before enabling `sorcerers-duel`, and point the autostart line at
the new `kiosk.sh` path.

## Code

| Path | Purpose |
| --- | --- |
| `public/shared/rules.js` | All tuning (mana, regen, speeds, hitbox, shield), coordinate mapping, spell pieces and timing. Shared by server, phones and TV. |
| `server/game.js` | Authoritative real-time duel: mana, drafts, casts, per-piece collision / block / hit / miss, HP, rematch |
| `server/server.js` | HTTP + HTTPS static server, WebSockets, QR code, setup page and certificate download |
| `public/phone/` | Wand: `phone.js` the camera view with your tracked hands, health and mana bars, touch/keyboard fallback; `title3d.js` the floating 3D title screen; `sfx.js` the phone's sounds; `hands.js` camera mode; `tracker.js` / `handpose.js` pose rules, smoothing, mapping |
| `public/shared/audio.js` | The small Web Audio synthesizer every sound effect is made with (no sound files) |
| `public/setup/` | First-time phone setup page (certificate install) |
| `public/tv/` | 3D arena (three.js): `title.js` the title screen's floating 3D letters, `scene.js` towers, the pre-rendered world, lake shimmer and mist, moon, sky and particles, `models.js` loads the Blender models, `textures.js` procedural textures and the baked sky, `wizard.js` sorcerers, `spell.js` spell trains and shields, `fx.js` casting effects (sigils, light columns, charging motes), `victory.js` the victory sequence, `results.js` the results card and its stats and quips, `sfx.js` the TV's sounds, `director.js` each half's camera director (the defence view when something is coming, otherwise the player's own wizard), `tv.js` split screen, HUD and flow |
| `public/tv/models/` | Blender-made models (`.glb`): the wizard and tower drawn live, plus the scenery used by the world renders |
| `public/tv/world/` | The world beyond the towers, pre-rendered as panoramas (`.webp`, with half-size `-low` copies) and `world.json` (camera spots and the lake's shoreline) |
| `tools/blender/` | `build_models.py` models, `build_title.py` the title screen's 3D lettering (Cinzel Decorative, SIL OFL), `build_world.py` renders the world with Cycles, `pack_world.py` converts the renders to WebP, `preview.py` renders model previews |
| `models/hand_landmarker.task` | MediaPipe Hand Landmarker model (Apache 2.0), served to phones |
| `tools/make-certs.sh` | Makes the local certificate authority and the Pi's HTTPS certificate |
| `tools/test-hands.cjs` | Checks handedness labels and pose rules on still photos in headless Chromium |
| `tools/build-artifact.mjs` | Builds the in-browser test bench (two phones and a TV in one page) |
| `pi/` | systemd unit and Chromium kiosk launcher |

## Rebuilding the art (Blender)

The models and the world are made by scripts with Blender 4 (tested with 4.0), headless:

```bash
# models → public/tv/models/*.glb (optionally just some: … -- public/tv/models wizard tower)
blender --background --factory-startup --python tools/blender/build_models.py
# the title screen's 3D letters → public/tv/models/title.glb
blender --background --factory-startup --python tools/blender/build_title.py
# the world → build/world/*.png and public/tv/world/world.json (add --quick for a fast draft)
blender --background --factory-startup --python tools/blender/build_world.py      # every view; or name some: -- slot0 eastA
python3 tools/blender/pack_world.py      # → public/tv/world/*.webp (needs Pillow)
```

Everything beyond the two towers is ray-traced once in Cycles (CPU, about 10–15 minutes a view)
from a set of spots the TV cameras use: behind each player, facing each wizard, high over the lake
and beside the lane on both sides (the last three as two halves of a full turn). The TV maps the
panoramas onto a dome behind the live towers, lake shimmer, mist, wizards and spells, so the Pi
draws the whole world as a few textured triangles; as a camera flies between spots it blends the
nearest two. The sky is left transparent in the renders; the TV draws its own swirling one
behind. The camera shots (`director.js`, `tv.js`) stay at or near these spots: if you add or move
one, change `VIEWS` in `build_world.py` to match and render again.

How hits work: the phone canvas is a square slice across the duel lane (4.4 × 4.4 units). Spells fly
straight, so where you draw on your canvas is where the spell arrives. Your rival's canvas is
mirrored, because they face the other way. Each piece is checked when it reaches the defender's
shield plane: inside the shield circle it is blocked; otherwise inside the hitbox it hits; otherwise it
misses and flies on. Two enemy pieces that pass each other within `COLLIDE_DIST` both dissipate.
