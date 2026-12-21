# Physical evidence and wind in Film

## Running a headless experiment

Run `node bin/bluedraft-companion.mjs verify-phys rig.glb case.json` from the Companion checkout with Node 24 and the linked Brain package. Redirect stdout to save the JSON receipt. Exit 0 means the named claims have evidence, 6 means a valid experiment did not certify, and 2 means the inputs or execution failed. This command makes no database changes. A local host can call `verifyPhysics({glb, scenario, brain, identity})` with its own trusted identity to record the evidence. Recheck against the current plan and source before use. A digest does not authenticate the sender.

The following case expects named rigid triangular meshes in the active scene of a self-contained GLB, in metres with +Y up. Place the article above the shelf. The frame and tray form a separate horizontal slide. To check only the drop, remove the slide and its two bodies from both the model and the case.

```json
{
  "schema": "bluedraft.physics-case.v1",
  "floor_level_m": 0,
  "drop": {"body": "article", "support": "shelf"},
  "bodies": [
    {"id": "article", "held": false, "mass_kg": 0.25, "initial_velocity_mps": [0,0,0]},
    {"id": "shelf", "held": true, "mass_kg": 8, "initial_velocity_mps": [0,0,0]},
    {"id": "tray", "held": false, "mass_kg": 1.45, "initial_velocity_mps": [0,0,0]},
    {"id": "frame", "held": true, "mass_kg": 15, "initial_velocity_mps": [0,0,0]}
  ],
  "slide": {
    "body": "tray", "frame": "frame", "axis": [1,0,0],
    "stroke_m": 0.14, "detent_m": 0.004, "preload_n": 14,
    "load_n": 10, "effort_n": 25, "damping_ns_m": 32
  }
}
```

Each body uses its own node name by default. Set `nodes` to a list of distinct node names for a compound body. Every active primitive must belong to exactly one body. The default cuboid approximation is checked per primitive in world coordinates. Author separate box-shaped members for a frame with an opening. A fixed body may instead declare `"collider":"trimesh"`. Dynamic meshes require verified axis-aligned box members. The floor is declared independently. The rail is an ideal horizontal prismatic joint with a hard stop and a detent that releases linearly over the declared distance. Its properties and the masses are authored assumptions.

The host runs gravity, missing support and zero gravity, then higher effort and the same load with the detent removed when the slide is present. Runs start from identical poses at 240 and 480 Hz for two seconds. Inspect `checks` and `observations.runs` for the measured outcomes. Physical verification applies to the simulated claims and supplied loads only.

## Wind-driven subjects

In Film, describe a flexible object, what it is attached to, wind direction and the action to reveal. The director can add a `wind` field alongside `actors` in the scene design. For example, a pole whose surface passes through x=0, y=0 from z=1100 to 1500 mm could support this banner.

```json
{
  "mean_mps": [3, 2, 0],
  "seed": 43,
  "gusts_enabled": true,
  "gust_amplitude_mps": 1,
  "subjects": [{
    "id": "cloth", "kind": "anchored_banner",
    "material": "linen", "support": "pole", "exposure": 1,
    "origin": [0,0,1500], "u_dir": [1,0,0], "v_dir": [0,0,-1],
    "width_m": 0.7, "height_m": 0.4, "areal_density_kg_m2": 0.2,
    "pin_mode": "hoist_edge", "cols": 6, "rows": 4
  }]
}
```

Use a declared opaque material and a fixed, unparented support. Wind subjects get their own actor IDs. Each pin must be within 2 mm of the support surface. Use `anchored_stem` for a tapered cantilever with `root_pos`, `axis_dir`, `across_dir`, `length_m`, `radius_base_m`, `radius_tip_m`, `mass_kg` and `bending_stiffness_nm2`. Origin and root positions follow scene conventions in mm with +Z up. Directions are unitless. Wind, gravity, mass and suffixed dimensions use SI units.

Exposure scales mean and gust airspeed from 0 to 1. The solver uses one timeline with 240 Hz integration, 48 Hz position samples and 24 fps shots. Stage and the exported Performance animation use the same samples at shutter times. For cloth faces that could turn obtuse along the chosen edge, Film uses three pairs of right triangles around the incenter. This choice spans the entire take, including cuts. The extra pieces count toward the playback budget and leave the simulated vertices unchanged. Keep clearance around the fabric. The current solver does not test collisions with other objects, self-contact or tearing. Film wind motion alone does not certify gravity, support or release claims.

See `tests/scene-wind.test.mjs` and `tests/gravity-verify.test.mjs` for complete runnable cases, including optional native and local GPU runs.

## Interpreting the evidence

The selected take's `assembly.json` includes `wind.subjects[].convergence`. Film checks the 240 Hz simulation against an independent 480 Hz run at the same 48 Hz sample times. It checks the stem tip and each unpinned fabric corner independently. The relative error is the length of the trajectory difference divided by the length of the travel from rest. A difference above 5%, excessive strain or acceleration, or anchor drift flags the movement for review. A warning stays in the selected take and reaches the director. It does not prevent an intentional creative export. Simulation diagnostics do not confer physics certification.

For a banner, `normal_viscous_speed_mps` optionally adds linear drag normal to the cloth. Omission, null and zero retain quadratic pressure even with feedback enabled. Values from 0 to 5 m/s are supported. The separate impulse in `total_viscous_impulse_ns` is already included in the total.

Film checks both step sizes in `convergence.energy`. It reconstructs mechanical energy and the signed balance residual from work on the bodies and internal losses. It records fluid dissipation separately. The current kernel measures work along each displacement after an implicit first step and uses an energy-momentum midpoint update. Numerical damping stays in the signed residual, separate from physical damping. The audit also recognizes the trapezoidal work label on older evidence. A missing or unknown calculation method flags the evidence for review. A sustained 12-second gust study replays the first six seconds and checks both sampled and substep energy peaks. The old six-second ratio remains visible for comparison.

With `forcing_stop_s` on a 48 Hz sample inside a take, Film verifies poses and kinetic energies against a separate run ending at the stop. The instantaneous ratio remains under `decay_ratio_after_stop` and the solver value under `kernel_decay_ratio`. A swinging object can have almost zero speed at the stop. The release check therefore compares mean kinetic energies in the first half second after the 50 ms fade and the final half second. For a stop at 1.5 s in a four-second take these are samples 75–98 and 169–192. Film also checks the mechanical energy drop and the balance after the fade. The 15% window threshold applies after 2.5 seconds of release. Shorter observations are labelled separately. Off-clock stops, overlapping windows and missing measurements remain unknown. Without a stop there is no release claim.

The shot study also flags a fabric subject mask shrinking below one fifth of its observed peak, as a framing cue. That cue uses all the actors in the requested mask.

Set `BD_WAVE_HOLDOUT=1` to include the independent bracket and canopy constructions in the tests, `BD_WAVE_NATIVE` to a local executable accepting wind request JSON on stdin and writing the native solve JSON on stdout, and `BD_WAVE_FILM=1` for the local Film and render proof. The Film test substitutes deterministic provider responses and requires the render and validation tools. `BD_EVIDENCE` can point to an existing empty directory to retain output.
