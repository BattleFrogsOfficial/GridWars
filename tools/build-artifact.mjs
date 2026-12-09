// Builds a self-contained browser test bench (TV + two phones on one page, game logic in the
// page instead of on the Pi) into dist/artifact/. Run: node tools/build-artifact.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SRC = path.join(ROOT, 'public');
const OUT = path.join(ROOT, 'dist', 'artifact');
const THREE_URL = './vendor/three/three.module.js';   // shipped with the page (MIT, licence kept)
const SEARCH = '<meta name="claude:search" content="The Sorcerer\'s Duel test bench: a TV screen and two phone screens side by side for trying a 1v1 drawn-spell sorcerer duel in one browser. Draw spells with mouse-driven fake hands or the mouse, cast them in real time, and watch them fly as trains of light across a split-screen 3D arena.">';

fs.rmSync(OUT, { recursive: true, force: true });
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
function write(rel, text) {
  const f = path.join(OUT, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
}
function must(text, from, to) {
  if (!text.includes(from)) throw new Error(`build: expected to find ${from}`);
  return text.split(from).join(to);
}
const relImports = (t) => t.replaceAll("from '/shared/", "from '../shared/");

for (const f of ['scene.js', 'wizard.js', 'spell.js', 'textures.js', 'title.js', 'glb.js', 'director.js', 'fx.js', 'sfx.js', 'victory.js', 'results.js']) write(`tv/${f}`, relImports(read(`public/tv/${f}`)));
write('tv/models.js', must(relImports(read('public/tv/models.js')), '`${n}.glb`', '`${n}.json`'));
// The Blender-made models and the pre-rendered world (binary files, copied as they are)
const copyDir = (dir, keep) => {
  fs.mkdirSync(path.join(OUT, dir), { recursive: true });
  for (const f of fs.readdirSync(path.join(SRC, dir)).filter(keep)) fs.copyFileSync(path.join(SRC, dir, f), path.join(OUT, dir, f));
};
// The models as glTF JSON with the buffer embedded (.json: the artifact host doesn't serve .glb)
for (const n of ['wizard', 'tower', 'title']) {
  const glb = fs.readFileSync(path.join(SRC, 'tv', 'models', `${n}.glb`));
  const jl = glb.readUInt32LE(12), json = JSON.parse(glb.subarray(20, 20 + jl).toString('utf8'));
  const bl = glb.readUInt32LE(20 + jl), bin = glb.subarray(28 + jl, 28 + jl + bl);
  json.buffers = [{ byteLength: bin.length, uri: 'data:application/octet-stream;base64,' + bin.toString('base64') }];
  write(`tv/models/${n}.json`, JSON.stringify(json));
}
// (the Cinzel web font is not shipped in the bench: the page text falls back to Georgia)
copyDir('tv/world', (n) => /\.(webp|json)$/.test(n));
write('tv/tv.js', must(relImports(read('public/tv/tv.js')), "fetch('/api/join')", "fetch('join.json')"));
write('tv/tv.css', must(must(read('public/tv/tv.css'), ' cursor: none;', ''), "src: url('fonts/Cinzel.ttf') format('truetype');", "src: local('Cinzel');"));
write('phone/phone.js', relImports(read('public/phone/phone.js')));
write('phone/phone.css', must(read('public/phone/phone.css'), "src: url('/tv/fonts/Cinzel.ttf') format('truetype');", "src: local('Cinzel');"));
for (const f of ['sfx.js', 'title3d.js']) write(`phone/${f}`, relImports(read(`public/phone/${f}`)));
write('shared/audio.js', read('public/shared/audio.js'));
// Fake hands drive the real tracker; the camera module (hands.js, MediaPipe) is not shipped.
for (const f of ['tracker.js', 'handpose.js', 'fakehands.js']) write(`phone/${f}`, read(`public/phone/${f}`));
for (const f of ['three.module.js', 'three.core.js']) write(`vendor/three/${f}`, read(`node_modules/three/build/${f}`));
write('vendor/three/LICENSE', read('node_modules/three/LICENSE'));
write('shared/rules.js', read('public/shared/rules.js'));
write('shared/net.js', read('tools/artifact/net.js'));
write('shared/game.js', must(read('server/game.js'), "'../public/shared/rules.js'", "'./rules.js'"));

let tv = read('public/tv/index.html');
tv = must(tv, '"/vendor/three/three.module.js"', `"${THREE_URL}"`);
tv = must(tv, 'href="/tv/tv.css"', 'href="tv/tv.css"');
tv = must(tv, 'src="/tv/tv.js"', 'src="tv/tv.js"');
tv = must(tv, '</title>', `</title>\n  ${SEARCH}`);
write('tv.html', tv);

let phone = read('public/phone/index.html');
phone = must(phone, 'href="/phone/phone.css"', 'href="phone/phone.css"');
phone = must(phone, '"/vendor/three/three.module.js"', `"${THREE_URL}"`);
phone = must(phone, 'src="/phone/phone.js"', 'src="phone/phone.js"');
phone = must(phone, '</title>', `</title>\n  ${SEARCH}`);
write('phone.html', phone);

const qr = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><text x="5" y="6" font-size="2" text-anchor="middle" fill="#1a0f2e" font-family="sans-serif">test mode</text></svg>';
write('join.json', JSON.stringify({ url: 'http://the phones beside this TV/', svg: qr }));
write('index.html', must(read('tools/artifact/index.html'), '<!--SEARCH-->', SEARCH));
console.log('Built', OUT);
