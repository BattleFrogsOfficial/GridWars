// The sorcerer: a Blender model (public/tv/models/wizard.glb, built by tools/blender/build_models.py)
// after old fantasy paintings — heavy folded robe, mantle, long beard, crumpled hat, gnarled staff.
// It stays light for the Pi: soft shadows are baked into vertex colours and the fine wrinkles and
// beard strands come from small tiling detail maps. The (larger) hitbox lives in rules.js.

import * as THREE from 'three';
import { PLAYER_COLORS, RULES as R } from '/shared/rules.js';
import { clothDetail, hairDetail, bark } from './textures.js';
import { glowTexture, addRim } from './scene.js';
import { model, applyMaterials } from './models.js';

const HIT_RED = new THREE.Color(1, 0.15, 0.1);
const CHAR = new THREE.Color(0.05, 0.045, 0.045);
const EMBER = new THREE.Color(1, 0.3, 0.05);
const ORB_GLOW = glowTexture(64);

export class Wizard {
  constructor(slot) {
    this.slot = slot;
    const c = PLAYER_COLORS[slot];
    const color = new THREE.Color(c.hex);
    this.color = color;

    this.root = new THREE.Group();          // world position (x on pedestal), facing
    this.root.position.z = slot === 0 ? R.PLAYER_Z : -R.PLAYER_Z;
    this.root.rotation.y = slot === 0 ? Math.PI : 0;   // model faces +Z by default

    // Deep, painterly robes in the player's colour (like the red and blue wizards of old book
    // covers), a darker mantle, white hair, a rope belt.
    this.mats = [];
    const lam = (opts) => { const m = addRim(new THREE.MeshLambertMaterial({ vertexColors: true, ...opts }), 0x7a90ff, 0.5); this.mats.push(m); return m; };
    const robe = color.clone().multiplyScalar(0.42);
    const M = {
      Robe: lam({ color: robe, ...clothDetail(1.6, 1.2, 0.35) }),
      Mantle: lam({ color: robe.clone().multiplyScalar(0.7), ...clothDetail(2, 1.6, 0.35) }),
      Hat: lam({ color: robe.clone().multiplyScalar(0.9), ...clothDetail(2.4, 2.4, 0.3) }),
      Trim: lam({ color: 0xc89a5a }),
      Skin: lam({ color: 0xe0a88a }),
      Hair: lam({ color: 0xece6dc, emissive: 0x2c2a26, ...hairDetail(5, 1.2, 0.55) }),
      Wood: lam({ ...bark(2, 0.6), color: new THREE.Color(2.2, 1.9, 1.6) }),
      Eye: new THREE.MeshBasicMaterial({ color: 0x1c1418 }),
      Dark: new THREE.MeshBasicMaterial({ color: 0x0b0710 }),
    };
    this.extraMats = [M.Eye, M.Dark];
    const fig = applyMaterials(model('wizard').clone(true), (name, vc) => {
      const m = M[name] || M.Robe;
      if (!vc && m.vertexColors) { m.vertexColors = false; }
      return m;
    });
    this.root.add(fig);
    const node = (n) => { const o = fig.getObjectByName(n); if (!o) throw new Error(`wizard.glb: no ${n}`); return o; };
    this.body = node('Body');               // animated (bob, lean, flinch)
    this.hat = node('Hat');
    this.armR = { pivot: node('ArmR') };
    this.armL = { pivot: node('ArmL') };
    this.staff = node('Staff');
    const orbAt = node('Orb');

    this.orbMat = new THREE.MeshBasicMaterial({ color: c.glow });
    this.orb = new THREE.Mesh(new THREE.SphereGeometry(0.1, 12, 10), this.orbMat);
    orbAt.add(this.orb);
    // glow sprite rather than a point light (cheaper on the Pi)
    this.orbGlow = new THREE.Sprite(new THREE.SpriteMaterial({ map: ORB_GLOW, color: c.hex, transparent: true, opacity: 0.6, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.orbGlow.scale.setScalar(0.7);
    orbAt.add(this.orbGlow);

    this.state = 'idle';
    this.staffTilt = 0.15;
    this.stateT = 0;
    this.flash = 0;          // hit flash 0..1
    this.knock = 0;          // knockback lean
    this.dead = 0;           // 0..1 KO progress
    this.cheer = 0;
    this.x = 0;
    this.targetX = 0;
    this.focus = 0;          // casting intensity
    this.charred = 0;        // 0..1, set by the victory sequence
    this.crumble = 0;        // 0..1, set by the victory sequence
    this.orbColor = c.glow;
    this.tmp = new THREE.Vector3();
  }

  setState(s) { if (s !== this.state) { this.state = s; this.stateT = 0; } }
  hit(strength) { if (!(strength >= 0)) return; this.flash = 1; this.knock = Math.min(1, 0.3 + strength); }

  orbWorld(out = new THREE.Vector3()) { return this.orb.getWorldPosition(out); }

  update(t, dt) {
    this.stateT += dt;
    const st = this.state;
    const bob = Math.sin(t * 2 + this.slot) * 0.03;

    // arm poses (rotation.x on pivots: negative raises arm forward)
    let rX = 0.15, rZ = 0.18, lX = 0.1, lZ = -0.2;
    const casting = st === 'conjure' || st === 'summon' || st === 'finale' || st === 'unleash';
    if (st === 'conjure') {        // scribbling motion
      rX = -1.1 + Math.sin(t * 9) * 0.25; rZ = 0.3 + Math.cos(t * 7) * 0.25;
      lX = -0.5; lZ = -0.4;
    } else if (st === 'summon') {    // the spell hangs in front: wand drawn back high over the shoulder
      rX = -3.15 + Math.sin(t * 3) * 0.05; rZ = 0.12;
      lX = -1.3; lZ = -0.6 + Math.sin(t * 5) * 0.1;
    } else if (st === 'launch') {    // ...and thrown forward at the rival as the spell sets off
      const k = 1 - Math.pow(1 - Math.min(1, this.stateT * 6), 3);
      rX = -3.15 + 1.45 * k; rZ = 0.05;
      lX = -1.2 + 0.5 * k; lZ = -0.3;
    } else if (st === 'defend') {
      rX = -0.9; rZ = 0.6; lX = -1.2; lZ = -0.7;
    } else if (st === 'victory') {
      rX = -2.8 + Math.sin(t * 6) * 0.2; rZ = 0.2; lX = -0.2; lZ = -0.9;
    } else if (st === 'finale') {    // gathering the final spell: both arms raised high, trembling
      rX = -2.9 + Math.sin(t * 17) * 0.05; rZ = 0.15; lX = -2.6 + Math.sin(t * 13) * 0.06; lZ = -0.5;
    } else if (st === 'unleash') {   // thrusting it at the rival
      const k = Math.min(1, this.stateT * 6);
      rX = -2.9 + 1.4 * k; rZ = 0.05; lX = -2.6 + 1.3 * k; lZ = -0.35;
    }
    // The staff hangs from the hand, so it turns with the arm: raising the arm forward would tip
    // its top (and the orb) back over the shoulder. Give it its own tilt from upright instead,
    // + = top toward the rival: forward at the drawing, wound back, then whipped forward.
    let sW = 0.15;
    if (st === 'conjure') sW = 0.7 + Math.sin(t * 9 + 1) * 0.15;
    else if (st === 'summon') sW = -0.8;
    else if (st === 'launch') sW = -0.8 + 2.1 * (1 - Math.pow(1 - Math.min(1, this.stateT * 6), 3));
    else if (st === 'finale') sW = 0.25;
    else if (st === 'unleash') sW = 0.25 + 1.0 * Math.min(1, this.stateT * 6);
    else if (st === 'victory') sW = 0.1;
    else if (st === 'defend') sW = 0.35;
    const ease = Math.min(1, dt * (st === 'launch' ? 22 : 10));
    const ar = this.armR.pivot.rotation, al = this.armL.pivot.rotation;
    // Pose z values: rZ > 0 and lZ < 0 both swing the arm outward from the body.
    ar.x += (rX - ar.x) * ease; ar.z += (-rZ - ar.z) * ease;
    al.x += (lX - al.x) * ease; al.z += (-lZ - al.z) * ease;
    this.staffTilt += (sW - this.staffTilt) * ease;
    this.staff.rotation.x = this.staffTilt - ar.x;

    this.focus += ((casting || st === 'launch' ? 1 : 0) - this.focus) * Math.min(1, dt * 4);
    const pulse = 1 + this.focus * (0.6 + 0.4 * Math.sin(t * 12));
    this.orb.scale.setScalar(pulse);
    this.orbGlow.scale.setScalar(0.7 + this.focus * 1.1);
    this.orbGlow.material.opacity = 0.55 + this.focus * 0.4;

    // reactions
    this.flash = Math.max(0, this.flash - dt * 2.2);
    this.knock = Math.max(0, this.knock - dt * 1.6);
    for (const m of this.mats) {
      if (!m.userData.e) m.userData.e = { c: m.emissive.clone(), i: m.emissiveIntensity, col: m.color.clone() };
      m.emissive.copy(m.userData.e.c).lerp(HIT_RED, this.flash);
      m.emissiveIntensity = m.userData.e.i + this.flash * 1.2;
      // charred by the final spell: black as coal, with embers glowing through
      m.color.copy(m.userData.e.col).lerp(CHAR, this.charred);
      if (this.charred > 0) { m.emissive.lerp(EMBER, this.charred * (0.35 + 0.25 * Math.sin(t * 9 + m.id))); m.emissiveIntensity = Math.max(m.emissiveIntensity, this.charred * 0.8); }
    }
    this.orbMat.color.set(this.charred > 0.5 ? 0x222222 : this.orbColor);
    this.orbGlow.visible = this.charred < 0.5;
    // crumbling to ash: sinks into a heap from the top down
    this.root.scale.set(1 + this.crumble * 0.25, Math.max(0.001, 1 - this.crumble), 1 + this.crumble * 0.25);
    this.root.visible = this.crumble < 0.999;

    if (st === 'ko') this.dead = Math.min(1, this.dead + dt * 0.9);
    else this.dead = Math.max(0, this.dead - dt * 2);
    this.cheer = st === 'victory' ? Math.abs(Math.sin(t * 6)) * 0.25 : 0;

    this.body.position.y = bob + this.cheer - this.dead * 0.2;
    // lean back (away from facing) when hit or falling; a short lunge forward with the throw
    const lunge = st === 'launch' ? Math.sin(Math.PI * Math.min(1, this.stateT / 0.5)) * 0.14 : 0;
    this.body.rotation.x = -this.knock * 0.35 - this.dead * 1.35 + lunge;
    this.body.rotation.z = Math.sin(t * 1.3 + this.slot) * 0.02;
    this.hat.rotation.z = Math.sin(t * 2.1) * 0.04 + this.knock * 0.3;
  }
}
