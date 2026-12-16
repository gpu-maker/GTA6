# Jolt Physics in Port Meridian

The game's physics now runs on **Jolt Physics** instead of cannon-es.

- `lib/jolt-physics.wasm-compat.js` is the official WebAssembly build of Jolt (JoltPhysics.js 1.1.2, MIT licence in `lib/JOLT-LICENSE.txt`). The uploaded JoltPhysics zip is the C++ source of the same engine; a browser game needs the WebAssembly build, so that is what ships here. No build step: `index.html` maps `jolt-physics` to the local file.
- `physics.js` wraps Jolt in a small API (Body, World, shapes, ray casts, joints, contact events) so the game modules stay readable.
- Every system moved over: island height field and city colliders, the player capsule, cars (the tuned arcade suspension and tyre model now drives Jolt rigid bodies), crashes, ragdolls (Jolt swing-twist joints), grenades, camera and bullet ray casts.

## Getting hit by cars

- Any car going faster than 18 km/h (`VEH.KNOCKDOWN_SPEED` in vehicle.js) throws the person it hits, the player included, as a ragdoll. The ragdoll collides with the car, so people go over the bonnet or under the wheels.
- Damage scales with speed as before. If they survive, they lie there for 1.4 to 4.5 s, then get back up (`CHAR.KNOCKDOWN_*` in characters.js). Hitting them again while they're down hurts more.
- Slower bumps still just shove people aside.
- Pedestrians scream, then get up and run. Police officers get up and carry on.
- While you're down you can't move, shoot or get into cars, and the camera follows your body.
