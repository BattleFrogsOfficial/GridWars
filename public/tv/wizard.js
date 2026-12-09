// Procedural sorcerer. Stands still on the pedestal; the (larger) hitbox lives in rules.js.

import * as THREE from 'three';
import { BODY, PLAYER_COLORS, RULES as R } from '/shared/rules.js';

const HIT_RED = new THREE.Color(1, 0.15, 0.1);

export class Wizard {
  constructor(slot) {
    this.slot = slot;
    const c = PLAYER_COLORS[slot];
    const color = new THREE.Color(c.hex);
    this.color = color;
    const dark = color.clone().multiplyScalar(0.45);

    this.root = new THREE.Group();          // world position (x on pedestal), facing
    this.body = new THREE.Group();          // animated (bob, lean, flinch)
    this.root.add(this.body);
    this.root.position.z = slot === 0 ? R.PLAYER_Z : -R.PLAYER_Z;
    this.root.rotation.y = slot === 0 ? Math.PI : 0;   // model faces +Z by default

    this.mats = [];
    const mat = (opts) => { const m = new THREE.MeshStandardMaterial({ roughness: 0.75, flatShading: true, ...opts }); this.mats.push(m); return m; };
    const robeMat = mat({ color: dark });
    const trimMat = mat({ color, emissive: color, emissiveIntensity: 0.35 });
    const skinMat = mat({ color: 0xe8c4a0 });
    const beardMat = mat({ color: 0xe9e6f2 });
    const hatMat = mat({ color: dark.clone().multiplyScalar(0.9) });

    const B = BODY;
    // Robe (lathe of the hitbox trapezoid, slightly flared hem)
    const prof = [
      new THREE.Vector2(0, 0), new THREE.Vector2(B.robeHalfBottom, 0), new THREE.Vector2(B.robeHalfBottom * 0.92, 0.25),
      new THREE.Vector2(B.robeHalfTop * 1.05, B.robeTop - 0.1), new THREE.Vector2(B.robeHalfTop * 0.6, B.robeTop + 0.05), new THREE.Vector2(0, B.robeTop + 0.05),
    ];
    const robe = new THREE.Mesh(new THREE.LatheGeometry(prof, 14), robeMat);
    this.body.add(robe);
    const hem = new THREE.Mesh(new THREE.TorusGeometry(B.robeHalfBottom * 0.97, 0.03, 5, 24), trimMat);
    hem.rotation.x = Math.PI / 2; hem.position.y = 0.04;
    this.body.add(hem);
    const belt = new THREE.Mesh(new THREE.TorusGeometry(0.31, 0.035, 5, 20), trimMat);
    belt.rotation.x = Math.PI / 2; belt.position.y = 0.85;
    this.body.add(belt);

    // Head
    const head = new THREE.Mesh(new THREE.IcosahedronGeometry(B.headR, 1), skinMat);
    head.position.y = B.headY;
    this.body.add(head);
    const beard = new THREE.Mesh(new THREE.ConeGeometry(0.2, 0.55, 7), beardMat);
    beard.rotation.x = Math.PI;
    beard.position.set(0, B.headY - 0.32, 0.15);
    this.body.add(beard);
    const eyeMat = new THREE.MeshBasicMaterial({ color: c.glow });
    for (const sx of [-0.09, 0.09]) {
      const e = new THREE.Mesh(new THREE.SphereGeometry(0.035, 6, 6), eyeMat);
      e.position.set(sx, B.headY + 0.04, B.headR * 0.9);
      this.body.add(e);
    }

    // Hat with a bent tip
    this.hat = new THREE.Group();
    this.hat.position.y = B.hatBase;
    const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.52, 0.52, 0.04, 20), hatMat);
    this.hat.add(brim);
    const cone1 = new THREE.Mesh(new THREE.CylinderGeometry(0.17, B.hatHalf, 0.42, 12), hatMat);
    cone1.position.y = 0.21;
    this.hat.add(cone1);
    const tip = new THREE.Mesh(new THREE.ConeGeometry(0.17, 0.36, 12), hatMat);
    tip.position.set(0, 0.55, -0.06);
    tip.rotation.x = -0.45;
    this.hat.add(tip);
    const band = new THREE.Mesh(new THREE.CylinderGeometry(B.hatHalf * 0.93, B.hatHalf * 0.97, 0.07, 12), trimMat);
    band.position.y = 0.06;
    this.hat.add(band);
    this.body.add(this.hat);

    // Arms: shoulder pivots so we can pose them
    const sleeveGeo = new THREE.CylinderGeometry(0.07, 0.13, 0.62, 7);
    sleeveGeo.translate(0, -0.31, 0);
    const handGeo = new THREE.SphereGeometry(0.07, 6, 6);
    const makeArm = (side) => {
      const pivot = new THREE.Group();
      pivot.position.set(side * 0.26, 1.33, 0);
      const sleeve = new THREE.Mesh(sleeveGeo, robeMat);
      pivot.add(sleeve);
      const hand = new THREE.Mesh(handGeo, skinMat);
      hand.position.y = -0.66;
      pivot.add(hand);
      this.body.add(pivot);
      return { pivot, hand };
    };
    // Facing +Z, the character's right hand is at -X.
    this.armR = makeArm(-1);
    this.armL = makeArm(1);

    // Staff in the right hand
    this.staff = new THREE.Group();
    this.staff.position.y = -0.66;
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.04, 2.0, 6), mat({ color: 0x5a3a22 }));
    shaft.position.y = 0.25;
    this.staff.add(shaft);
    const claw = new THREE.Mesh(new THREE.TorusGeometry(0.11, 0.025, 5, 10, Math.PI * 1.5), mat({ color: 0x8a6a3a, metalness: 0.4 }));
    claw.position.y = 1.28;
    claw.rotation.z = Math.PI * 0.75;
    this.staff.add(claw);
    this.orbMat = new THREE.MeshBasicMaterial({ color: c.glow });
    this.orb = new THREE.Mesh(new THREE.SphereGeometry(0.1, 12, 10), this.orbMat);
    this.orb.position.y = 1.3;
    this.staff.add(this.orb);
    this.orbLight = new THREE.PointLight(color, 3, 6, 1.5);
    this.orbLight.position.y = 1.3;
    this.staff.add(this.orbLight);
    this.armR.pivot.add(this.staff);

    this.state = 'idle';
    this.stateT = 0;
    this.flash = 0;          // hit flash 0..1
    this.knock = 0;          // knockback lean
    this.dead = 0;           // 0..1 KO progress
    this.cheer = 0;
    this.x = 0;
    this.targetX = 0;
    this.focus = 0;          // casting intensity
    this.tmp = new THREE.Vector3();
  }

  // Seen from behind in its own player's view, the wizard turns see-through so it hides nothing.
  setGhost(on) {
    if (this.ghost === on) return;
    this.ghost = on;
    for (const m of [...this.mats, this.orbMat]) {
      m.transparent = true;            // fixed, so toggling never needs a shader rebuild
      m.opacity = on ? 0.35 : 1;
      m.depthWrite = !on;
    }
  }

  setState(s) { if (s !== this.state) { this.state = s; this.stateT = 0; } }
  hit(strength) { this.flash = 1; this.knock = Math.min(1, 0.3 + strength); }

  orbWorld(out = new THREE.Vector3()) { return this.orb.getWorldPosition(out); }

  update(t, dt) {
    this.stateT += dt;
    const st = this.state;
    const bob = Math.sin(t * 2 + this.slot) * 0.03;

    // arm poses (rotation.x on pivots: negative raises arm forward)
    let rX = 0.15, rZ = 0.18, lX = 0.1, lZ = -0.2;
    const casting = st === 'conjure' || st === 'summon';
    if (st === 'conjure') {        // scribbling motion
      rX = -1.1 + Math.sin(t * 9) * 0.25; rZ = 0.3 + Math.cos(t * 7) * 0.25;
      lX = -0.5; lZ = -0.4;
    } else if (st === 'summon') {
      rX = -1.5 + Math.sin(t * 3) * 0.08; rZ = 0.15;
      lX = -1.3; lZ = -0.6 + Math.sin(t * 5) * 0.1;
    } else if (st === 'launch') {
      const k = Math.min(1, this.stateT * 4);
      rX = -1.5 - 0.6 * k; rZ = 0.05;
      lX = -1.2; lZ = -0.3;
    } else if (st === 'defend') {
      rX = -0.9; rZ = 0.6; lX = -1.2; lZ = -0.7;
    } else if (st === 'victory') {
      rX = -2.8 + Math.sin(t * 6) * 0.2; rZ = 0.2; lX = -0.2; lZ = -0.9;
    }
    const ease = Math.min(1, dt * 10);
    const ar = this.armR.pivot.rotation, al = this.armL.pivot.rotation;
    // Pose z values: rZ > 0 and lZ < 0 both swing the arm outward from the body.
    ar.x += (rX - ar.x) * ease; ar.z += (-rZ - ar.z) * ease;
    al.x += (lX - al.x) * ease; al.z += (-lZ - al.z) * ease;

    this.focus += ((casting || st === 'launch' ? 1 : 0) - this.focus) * Math.min(1, dt * 4);
    const pulse = 1 + this.focus * (0.6 + 0.4 * Math.sin(t * 12));
    this.orb.scale.setScalar(pulse);
    this.orbLight.intensity = 2 + this.focus * 10;

    // reactions
    this.flash = Math.max(0, this.flash - dt * 2.2);
    this.knock = Math.max(0, this.knock - dt * 1.6);
    for (const m of this.mats) {
      if (!m.userData.e) m.userData.e = { c: m.emissive.clone(), i: m.emissiveIntensity };
      m.emissive.copy(m.userData.e.c).lerp(HIT_RED, this.flash);
      m.emissiveIntensity = m.userData.e.i + this.flash * 1.2;
    }

    if (st === 'ko') this.dead = Math.min(1, this.dead + dt * 0.9);
    else this.dead = Math.max(0, this.dead - dt * 2);
    this.cheer = st === 'victory' ? Math.abs(Math.sin(t * 6)) * 0.25 : 0;

    this.body.position.y = bob + this.cheer - this.dead * 0.2;
    this.body.rotation.x = -this.knock * 0.35 - this.dead * 1.35;   // lean back (away from facing)
    this.body.rotation.z = Math.sin(t * 1.3 + this.slot) * 0.02;
    this.hat.rotation.z = Math.sin(t * 2.1) * 0.04 + this.knock * 0.3;
  }
}
