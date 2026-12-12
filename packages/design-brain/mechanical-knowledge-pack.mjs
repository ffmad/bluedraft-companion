/**
 * Verified Mechanical, Horological & Structural Engineering Reference Pack
 * Seeded into ~/.bluedraft/brain/global/patterns/ so BlueDraft agents pull real
 * ISO tolerances, standard joint kinematics, and canonical sub-assembly decompositions
 * via `brain_brief` instead of guessing ("au doigt mouillé").
 */

export const MECHANICAL_KNOWLEDGE_PACK = [
  {
    id: "global/patterns/mech-threads-fasteners-seals",
    scope: "global",
    type: "pattern",
    title: "Mechanical Standard: Threads, Fasteners, Helical Seals & Bayonet Locks",
    taxonomy: ["engineering", "mechanics", "fasteners"],
    tags: ["thread", "screw", "helical", "fastener", "o-ring", "seal", "bayonet", "caseback", "crown", "cap", "tolerance"],
    confidence: "verified",
    compiledTruth: `Use verified thread, sealing, and helical motion standards whenever designing threaded closures, screw-down casebacks, screw crowns, lenses, or twist-lock bayonets:

- **Thread Pitches (ISO Metric & Horological):**
  - Micro-mechanics & watchmaking screws: M0.8–M1.6 (pitch 0.20–0.35 mm).
  - Watch screw-down casebacks & camera filter rings: fine-pitch metric **0.50–0.75 mm/rev**, engagement **1.5–3.0 full turns** (e.g. 720° = 2 turns for clean animation, or 1080° = 3 turns for 5–10 ATM cases).
  - General enclosures & brackets: ISO coarse M2 (0.4 mm), M2.5 (0.45 mm), M3 (0.5 mm), M4 (0.7 mm), M5 (0.8 mm), M6 (1.0 mm).
  - Minimum thread engagement depth: **≥ 1.2×D** in steel/titanium, **≥ 1.5×D** in brass/aluminum, **≥ 2.0×D** in engineering polymers (or brass heat-set inserts).
- **O-Ring & Gasket Gland Rules:**
  - Static axial/radial face seal (caseback, crystal): groove depth = **75–85%** of O-ring cross-section (**15–25% squeeze**), groove width = **1.30–1.40×** cross-section to allow expansion.
  - Dynamic sliding/rotating stem seal (watch crown/pusher tube): **10–15% squeeze** to minimize friction while staying water-resistant.
- **Kinematics Rule (NEVER pure slide for threaded parts!):**
  - Screw-down casebacks, screw crowns, lens caps, and jar lids MUST use \`kind = "screw"\` with \`pitch_per_rev\` (helical coupled rotation + axial travel), NOT pure \`slide\`.
  - Portafilters, camera lenses, and twist-lock canisters MUST use \`kind = "bayonet"\` (axial insert \`lift\` followed by **30°–60°** locking twist).
- Related standards: [[global/patterns/mech-kinematics-animation-grammar]], [[global/patterns/arch-mechanical-chronograph]], [[global/patterns/arch-thermal-fluid-appliance]].`,
  },
  {
    id: "global/patterns/mech-hinges-pivots-latches",
    scope: "global",
    type: "pattern",
    title: "Mechanical Standard: Hinges, Pivots, Pop-Pivot Hatches & Latches",
    taxonomy: ["engineering", "mechanics", "hinges"],
    tags: ["hinge", "pivot", "pop_pivot", "latch", "snap_fit", "clamshell", "hatch", "clearance", "swept"],
    confidence: "verified",
    compiledTruth: `Use verified hinge geometry, pivot placement, and swept-clearance rules for lids, doors, hatches, and clasps:

- **Pivot Placement & Geometry:**
  - Always place the hinge \`pivot\` on the **exterior seam edge** (or true dual-axis center for concealed clamshell hinges) so the rotating lid's back lip never intersects the rear base wall during opening.
  - Standard opening angles: consumer clamshell cases **95°–110°** (with physical back-stop), laptops **130°–145°**, watch folding clasps **70°–115°**, vehicle crew hatches **85°–105°**.
- **Pop-Pivot / Over-Center Armored & Pressurized Hatches:**
  - Flush-seated thick hatches (armored vehicles, aircraft doors, pressure chambers) cannot rotate from a flush seat without fouling the rim. Use \`kind = "pop_pivot"\`: vertical \`lift\` first (typically **1.2×–1.6×** lip thickness) to clear the coaming, then swing open around the offset hinge arm.
- **Snap-Fits & Magnetic Closures:**
  - Cantilevered plastic snap hook: undercut **0.6–1.2 mm**, lead-in ramp **25°–35°**, return ramp **45°–60°** (releasable).
  - Neodymium magnetic lid detents (N52 Ø3–6 mm × 1.5–2 mm): recess **0.3–0.5 mm** behind mating skin (never proud of contact plane) with **0.15–0.25 mm** air gap.
- **Mandatory Swept Clearances (\`verify-geo --sweep-steps 36\`):**
  - Precision machined metal (watches, optics): **≥ 0.15 mm**.
  - Consumer molded polymer (cases, handhelds): **≥ 0.35–0.50 mm**.
  - Heavy vehicles / industrial hatches: **≥ 1.5–3.0 mm**.
- Related standards: [[global/patterns/mech-kinematics-animation-grammar]], [[global/patterns/arch-consumer-audio-case]], [[global/patterns/arch-articulated-vehicle-turret]].`,
  },
  {
    id: "global/patterns/mech-buttons-pushers-detents",
    scope: "global",
    type: "pattern",
    title: "Mechanical Standard: Pushers, Tactile Switches & Multi-Detent Crown Shafts",
    taxonomy: ["engineering", "mechanics", "actuators"],
    tags: ["pusher", "button", "crown", "detent", "momentary", "switch", "bezel", "ratchet", "multi_dof", "actuator"],
    confidence: "verified",
    compiledTruth: `Real mechanical user controls have crisp tactile strokes, spring return, and multi-position detents — never generic slow open/close sliders:

- **Momentary Mechanical Pushers (Chronograph Start/Stop/Reset, Camera Shutter, Triggers):**
  - Travel stroke: **0.6–1.2 mm** (watch chronograph pushers typically **0.8–1.0 mm**), radial guide-tube clearance **0.05–0.10 mm** with return coil spring & stem O-ring.
  - Kinematics: \`kind = "slide"\`, \`motion_profile = "momentary"\`, \`duration_s = 0.25–0.35\`. Never hold both Start and Reset pushers depressed simultaneously in a demo!
- **Multi-Detent Pull-and-Turn Shafts (Watch Crowns, Pull-Out Knobs):**
  - Requires **2 stacked DOFs** via \`parent_joint\`:
    1. Axial pull (\`kind = "slide"\`): Position 0 (in/locked, \`0 mm\`) → Position 1 (date/quick-set, \`+0.7–0.9 mm\`) → Position 2 (time-setting + balance hacking, \`+1.4–1.8 mm\`).
    2. Rotary wind/set (\`kind = "spin"\`, \`parent_joint = "pull_crown_set"\`): drives gear train / hands via \`driven_by\` (gated on pull position when setting time).
- **Indexed Rotary Bezels & Detent Dials:**
  - Diver / timer bezels: **60-click** (\`step_deg = 6.0°\`) or **120-click** (\`step_deg = 3.0°\`) unidirectional ratchet (\`motion_profile = "ratchet_step"\`).
  - Tactile PCB dome switches: actuation stroke **0.25–0.45 mm**, button cap radial clearance **0.20–0.30 mm** in bezel cutout.
- Related standards: [[global/patterns/mech-gear-trains-couplings]], [[global/patterns/arch-mechanical-chronograph]].`,
  },
  {
    id: "global/patterns/mech-gear-trains-couplings",
    scope: "global",
    type: "pattern",
    title: "Mechanical Standard: Gear Trains, Coaxial Arbors, Ratchets & Oscillators",
    taxonomy: ["engineering", "mechanics", "gears"],
    tags: ["gear", "train", "ratio", "coaxial", "column_wheel", "ratchet", "balance_wheel", "oscillate", "rotor", "flyback"],
    confidence: "verified",
    compiledTruth: `Coupled mechanical assemblies transmit exact ratios and cyclic/oscillatory motion — keep moving elements as separate meshes so they can be driven accurately:

- **Coaxial Timekeeping Gear Ratios:**
  - Minute hand to Hour hand: exact **12:1 reduction** (\`ratio = 0.083333\`, cannon pinion → minute wheel → hour wheel).
  - Running Seconds to Minute hand: **60:1 reduction** (\`ratio = 0.016667\`).
  - Chronograph 30-Minute Counter: steps **+12°** (\`360° / 30\`) per full 360° revolution of the central chronograph sweep hand.
  - **CRITICAL Modeling Rule:** Every independently moving hand MUST be its own named mesh (NEVER merge hour, minute, and subdial hands into one mesh!).
- **Column-Wheel & Ratchet Indexing:**
  - Mechanical chronograph column wheels have **6, 8, or 10 pillars**; each Start/Stop press advances the wheel by **360° / N** (e.g. **+36°** for a 10-pillar wheel, \`driven_by.mode = "step"\`), toggling the lateral clutch between engaged (Start) and disengaged (Stop).
- **Harmonic Oscillators (Balance Wheel & Escapement):**
  - Swiss mechanical chronographs beat at **28,800 vph = 4.0 Hz** (8 semi-oscillations/sec) or **21,600 vph = 3.0 Hz**; typical balance wheel amplitude **±260°–300°** (\`kind = "oscillate"\`, \`freq_hz = 4.0\`, \`range = [-270, 270]\`).
  - **CRITICAL Modeling Rule:** Separate the oscillating \`balance_wheel\` mesh from fixed bridges and continuously rotating gear-train wheels!
- **Gravity-Driven Automatic Winding Rotors:**
  - Eccentric weighted semicircular rotor spins continuously around the caliber center (\`kind = "spin"\`, \`motion_profile = "continuous"\`, range \`[0, 360]\`), visible through an exhibition sapphire caseback.
- **Chronograph Flyback / Zero-Reset:**
  - Heart-cam reset hammer snaps the central sweep hand and chronograph subdials back to 12 o'clock (\`motion_profile = "flyback"\`, \`driven_by.mode = "trigger_reset"\`) — never smoothly rewinding counterclockwise.
- Related standards: [[global/patterns/mech-kinematics-animation-grammar]], [[global/patterns/arch-mechanical-chronograph]].`,
  },
  {
    id: "global/patterns/mech-enclosures-walls-tolerances",
    scope: "global",
    type: "pattern",
    title: "Mechanical Standard: Enclosures, Wall Thickness, Fits & Internal Standoffs",
    taxonomy: ["engineering", "mechanics", "enclosures"],
    tags: ["enclosure", "wall", "tolerance", "fit", "cnc", "injection", "crystal", "pcb", "battery", "clearance"],
    confidence: "verified",
    compiledTruth: `Ground every enclosure blueprint in manufacturable wall thicknesses, ISO shaft-hole fits, and real internal assembly margins:

- **Minimum Structural Wall Thickness:**
  - CNC 316L stainless steel / Grade 5 titanium: **0.8–1.2 mm** local minimum, **1.8–2.5 mm** structural case walls.
  - CNC 6061-T6 / 7075 aluminum: **1.0–1.5 mm** local, **2.0–3.0 mm** load-bearing.
  - Injection-molded ABS / PC / PA66: **1.2–2.5 mm** uniform wall (avoid >1.5× abrupt transitions to prevent sink marks; add 1°–2° draft).
  - 3D-printed resin/SLS nylon: **1.2–2.0 mm** functional minimum.
- **ISO Fits & Assembly Clearances:**
  - Precision sliding fit (ISO H7/g6 — pistons, pusher stems, guide rods): **0.01–0.04 mm** radial clearance.
  - Easy slip / service-removable fit (battery doors, trays, pods): **0.15–0.30 mm** per side.
  - Press-fit / gasket interference (sapphire crystal in nylon I-ring, bearings): **0.10–0.20 mm** interference.
- **Electronics, Optics & Thermal Packaging:**
  - Standard rigid FR-4 PCB thickness: **0.8 mm**, **1.0 mm**, or **1.6 mm**; keep **≥ 1.5 mm** keep-out above tall SMD components.
  - Li-Po pouch battery cells: reserve **+8–10% Z-axis swelling clearance** (never clamp rigid metal directly onto pouch faces).
  - Watch crystal-to-top-hand clearance: **≥ 0.35–0.60 mm** under sapphire dome; dial-to-hand stack spacing **0.25–0.40 mm** per coaxial tier.
- Related standards: [[global/patterns/mech-threads-fasteners-seals]], [[global/patterns/arch-consumer-audio-case]].`,
  },
  {
    id: "global/patterns/mech-kinematics-animation-grammar",
    scope: "global",
    type: "pattern",
    title: "BlueDraft v0.4 Mechanical Kinematics & Choreography Grammar",
    taxonomy: ["engineering", "mechanics", "kinematics"],
    tags: ["kinematics", "animation", "joint", "screw", "spin", "oscillate", "bayonet", "sequence", "multi_dof", "driven_by"],
    confidence: "verified",
    compiledTruth: `Always select the physically accurate BlueDraft v0.4 joint primitive, motion profile, coupling, and named sequence instead of defaulting everything to \`hinge\` or \`slide\`:

- **Joint Kind Selection Matrix:**
  - \`hinge\` — Single-axis rotational pivot (lids, doors, levers, buckle tangs). Units: degrees.
  - \`slide\` — Pure linear translation (pushers, pull-detents, trays, drawers, recoil barrels). Units: blueprint units (mm).
  - \`pop_pivot\` — Axial \`lift\` first, then rotational \`hinge\` (flush tank hatches, aircraft doors).
  - \`spin\` — Continuous 360° rotation around \`axis\` (watch hands, winding rotors, turrets, wheels, fan impellers). Units: degrees.
  - \`screw\` — Coupled helical rotation + axial travel (\`pitch_per_rev\` mm per 360° turn) for threaded casebacks, caps, screw crowns, leadscrews. Units: degrees.
  - \`oscillate\` — Harmonic sinusoid around \`axis\` (\`freq_hz\`, \`range = [-amp, +amp]\`) for watch balance wheels, pendulums, wipers. Units: degrees.
  - \`bayonet\` — Axial insert (\`lift\`) + twist lock (\`range\` degrees) for portafilters, camera lenses, twist-lock caps.
- **Motion Profiles & Couplings:**
  - Use \`motion_profile = "momentary"\` for spring-return buttons/pushers; \`"continuous"\` for loops/rotors; \`"ratchet_step"\` + \`step_deg\` for indexed wheels/bezels; \`"flyback"\` for zero-snap chronograph hands.
  - Use \`parent_joint\` to stack 2+ DOFs on one assembly (e.g. \`wind_crown\` stacked inside \`pull_crown_set\`).
  - Use \`driven_by\` (\`gear | step | trigger_start | trigger_reset\`, optional \`gate_joint\`) to link true cause-and-effect chains.
- **Named Sequences (\`[[sequences]]\`) — NEVER fire conflicting joints simultaneously:**
  - Always define 2–3 physically coherent choreographies (e.g. *Chrono Cycle*, *Inspect Interior*, *User Adjustment*) with a recommended \`camera\` preset instead of animating every slider to 100% at the same time.
  - Roll up L1/L2 sub-blueprint \`[[joints]]\` during recursive solve/assemble so deep mechanical internals animate automatically.
- Related standards: [[global/patterns/mech-gear-trains-couplings]], [[global/patterns/mech-buttons-pushers-detents]].`,
  },
  {
    id: "global/patterns/arch-mechanical-chronograph",
    scope: "global",
    type: "pattern",
    title: "Product Architecture: Mechanical Column-Wheel Chronograph Watch (3-Level Russian-Doll)",
    taxonomy: ["products", "watches", "horology"],
    tags: ["watch", "chronograph", "horology", "caliber", "caseback", "bezel", "dial", "hands", "rotor", "column_wheel", "balance_wheel"],
    confidence: "verified",
    compiledTruth: `Canonical 3-level Russian-Doll engineering decomposition and kinematic chain for a 39–42 mm mechanical chronograph wristwatch:

- **L0 — Exterior Case & Controls:**
  - \`head_midcase\`: 316L stainless steel case (Ø40–42 mm, lug-to-lug 47–49 mm, lug width 20 mm, Ø1.8 mm springbar bores, angled facet chamfers).
  - \`head_bezel_steel\` + \`head_bezel_insert\`: tachymeter scale ring (60–500 UPH, press-fit or 120-click ratchet).
  - \`head_crystal_ring\`: box/domed sapphire crystal + nylon gasket (≥0.4 mm clearance above top hand).
  - \`head_crown\` (3 o'clock): **2-DOF stacked joint** — \`pull_crown_set\` (\`slide\`, +1.5 mm) → child \`wind_crown\` (\`spin\`, drives minute/hour hands when pulled).
  - \`head_pusher_start\` (2 o'clock) & \`head_pusher_reset\` (4 o'clock): \`slide\` with \`motion_profile = "momentary"\` (0.9 mm travel along ±30° radial axes).
- **L1 — Dial, Separate Coaxial Hands, Exhibition Caseback & Strap:**
  - \`head_dial_plate\`, \`head_dial_rehaut\`, \`head_dial_batons\` (static dial assembly).
  - **Independent Moving Hand Meshes (NEVER merged!):**
    - \`head_hand_hour\` (lowest arbor, \`driven_by\` minute hand at \`1/12 = 0.08333\`).
    - \`head_hand_minute\` (middle arbor, \`driven_by\` \`wind_crown\` when crown pulled).
    - \`head_chrono_sweep\` (top arbor, central orange/contrast pointer, \`spin\` + \`flyback\`, started by Start pusher, zero-snapped by Reset pusher).
    - \`head_subdial_sec_9h\` (9 o'clock continuous running seconds, \`spin\` + \`continuous\`).
    - \`head_subdial_min_3h\` (3 o'clock 30-min chronograph counter, steps +12°/rev, \`flyback\` on Reset).
    - \`head_subdial_hr_6h\` (6 o'clock 12-hr chronograph counter, \`flyback\` on Reset).
  - \`head_caseback_ring\` + \`head_caseback_spacer\` (6-notch threaded exhibition caseback): \`kind = "screw"\`, \`range = [0, 720]\`, \`pitch_per_rev = 5.5\` (unscrews helically; watch strap clearance verified or strap unbuckled).
  - \`strap_leather_band\` + \`strap_springbar_top/bot\` + \`strap_tang_buckle\` (hinged buckle tang).
- **L2 — Automatic Column-Wheel Caliber (Visible Through Exhibition Caseback):**
  - Static structure: \`head_caliber_mainplate\`, \`head_caliber_bridges\`, \`head_caliber_rubies\`.
  - **Independent Moving Movement Meshes:**
    - \`head_caliber_rotor\` + \`head_caliber_rotor_weight\`: eccentric automatic rotor (\`spin\`, \`continuous\`, 360° around dial center).
    - \`head_caliber_balance_wheel\` (MUST be separate from gear train!): harmonic oscillator (\`oscillate\`, \`freq_hz = 4.0\`, \`range = [-270, 270]\`).
    - \`head_caliber_column_wheel\`: 10-pillar steel wheel (\`spin\`, \`ratchet_step\`, \`step_deg = 36\`, \`driven_by\` Start pusher \`mode = "step"\`).
    - \`head_caliber_gears\`: gear train wheels (\`spin\`, \`continuous\`).
- **Required Named Sequences:**
  1. \`chrono_cycle\` (Front camera): Press Start (momentary) → Column wheel indexes +36° & Chrono Sweep runs 360° → Press Stop → Press Reset (momentary) → Sweep snaps back to 12 o'clock.
  2. \`inspect_caliber\` (Back camera): Helical unscrew caseback (720° + -11 mm) → Automatic rotor swings 360° while balance wheel oscillates at 4 Hz.
  3. \`set_time\` (Hero camera): Pull crown (+1.5 mm) → Spin crown (360°) → Minute hand turns 360° & Hour hand advances 30° (12:1) → Push crown back in.
- Related standards: [[global/patterns/mech-threads-fasteners-seals]], [[global/patterns/mech-gear-trains-couplings]], [[global/patterns/mech-buttons-pushers-detents]].`,
  },
  {
    id: "global/patterns/arch-consumer-audio-case",
    scope: "global",
    type: "pattern",
    title: "Product Architecture: Hinged Wireless Earbuds Charging Case",
    taxonomy: ["products", "audio", "consumer-electronics"],
    tags: ["earbuds", "case", "audio", "clamshell", "hinge", "battery", "pcb", "usb_c", "pogo"],
    confidence: "verified",
    compiledTruth: `Canonical 2-to-3 level Russian-Doll structure for true-wireless audio charging cases:

- **L0 — Exterior Enclosure & Lid Kinematics:**
  - Lower outer shell + upper magnetic lid (\`kind = "hinge"\`, rear seam pivot, \`range = [0, 102]\` deg, swept clearance ≥ 0.35 mm, open stability \`stable_com\` margin ≥ 3 mm).
  - Recessed USB-C port bezel (bottom), flush RGB pairing LED diffuser (front), flush rear pairing button (\`slide\`, \`momentary\`, 0.4 mm stroke).
- **L1 — Molded Cradle, Electronics & Removable Earbuds:**
  - Twin-cavity molded inner cradle with gold spring-loaded pogo charging pins.
  - Main FR-4 PCB (1.0 mm) + Li-Po pouch battery (+10% Z swell gap) + neodymium lid detent magnets.
  - Left & Right earbuds (\`slide\` lift-out along cradle axis, ≥ 0.25 mm pocket slip clearance), each with acoustic driver housing, silicone ear-tip, mesh nozzle, touch stem, and metallic charging contacts.
- Related standards: [[global/patterns/mech-hinges-pivots-latches]], [[global/patterns/mech-enclosures-walls-tolerances]].`,
  },
  {
    id: "global/patterns/arch-thermal-fluid-appliance",
    scope: "global",
    type: "pattern",
    title: "Product Architecture: Espresso Machine & Thermal Fluid Appliances",
    taxonomy: ["products", "appliances", "thermal"],
    tags: ["espresso", "coffee", "appliance", "portafilter", "bayonet", "boiler", "pump", "steam_wand", "drip_tray", "tank"],
    confidence: "verified",
    compiledTruth: `Canonical sub-assembly and movement layout for countertop espresso & thermal fluid appliances:

- **L0 — Exterior Chassis & User Actuators:**
  - Brushed stainless/painted housing, cup warmer top tray, front pressure gauge + control buttons (\`slide\`, \`momentary\`, 1.0 mm stroke).
  - Removable rear water reservoir (\`slide\` vertical lift-out, clear of top rim).
  - Removable front drip tray + stainless grate (\`slide\` forward pull-out).
- **L1 — Grouphead, Portafilter & Steam Wand:**
  - Brass grouphead collar + silicone group gasket + shower screen.
  - Portafilter with dual locking ears: \`kind = "bayonet"\` (axial lift + **-45° → 0°** locking twist into grouphead; handle clear of chassis).
  - Articulated steam wand: ball-joint pivot (\`hinge\` swing out 0°–45°) + rotary steam valve knob (\`spin\` 0°–270°).
- **L2 — Internal Hydraulic & Thermal Core:**
  - Vibratory Ulka-style pump on rubber anti-vibration mounts, thermoblock/brass boiler (thermal air gap ≥ 4 mm from plastic panels), 3-way solenoid valve, braided silicone/PTFE tubing, power/PID control PCB shielded from moisture.
- Related standards: [[global/patterns/mech-threads-fasteners-seals]], [[global/patterns/mech-enclosures-walls-tolerances]].`,
  },
  {
    id: "global/patterns/arch-articulated-vehicle-turret",
    scope: "global",
    type: "pattern",
    title: "Product Architecture: Tracked/Wheeled Vehicle, Hull, Hatch & Turret",
    taxonomy: ["vehicles", "mechanics", "hard-surface"],
    tags: ["vehicle", "chassis", "tracks", "wheels", "turret", "hatch", "pop_pivot", "recoil", "suspension", "wz2100"],
    confidence: "verified",
    compiledTruth: `Canonical engineering layout and kinematic tree for combat vehicles, industrial rovers, and articulated turrets:

- **L0 — Running Gear & Propulsion Architecture:**
  - Independent roadwheels, drive sprocket, idler wheel, return rollers, and segmented track cassette with verified wheel-to-wheel and fender clearances (never fuse wheels into a monolithic box).
  - Wheels/sprockets/rollers use \`kind = "spin"\` (\`continuous\`, coaxial axle pivots).
- **L1 — Sealed Monocoque Hull, Interior & Entry Hatch:**
  - Structural armor shell + recessed radiator/intake louvers + lighting housings + clear interior cockpit volume sized to a 1.8 m operator silhouette.
  - Crew entry hatch uses \`kind = "pop_pivot"\` (vertical \`lift\` to clear recessed armor coaming, then swing open \`0° → 105°\` without colliding with the turret bustle).
- **L2 — Turret Ring & Weapon Cradle (Stacked Multi-DOF):**
  - Turret ring bearing: \`kind = "spin"\` (\`0° → 360°\`, yaw around \`+Y\`).
  - Elevation trunnion: \`kind = "hinge"\` (\`parent_joint = "turret_yaw"\`, \`-10° → +35°\` pitch around \`+X\`).
  - Gun barrel recoil assembly: \`kind = "slide"\` (\`parent_joint = "gun_elevation"\`, \`motion_profile = "momentary"\`, sharp kickback + damped return).
- Related standards: [[global/patterns/mech-hinges-pivots-latches]], [[global/patterns/mech-kinematics-animation-grammar]].`,
  },
];
