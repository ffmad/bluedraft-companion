# Checking a static fit in Studio

Describe which parts meet, the tolerances and the insertion direction. Put the
constraint in the native blueprint or in `model.extraToml`. Keep these limits
fixed while changing the shape. A box representing a housing needs a real
opening in its exported mesh to accept a peg.

- Use `peg_socket` for a cylindrical peg and bore. Derive both diameters from
  one nominal, and name the clearance basis, radial or diametral. Positive
  clearance means a gap. For press fits the check covers dimensions only.
  It cannot predict insertion force or whether the materials will yield.
- Use `seat_face` for a planar seat. Give the support normal, allowable gap
  and minimum fraction of the footprint that must be supported. Holes in a
  support reduce the measured area.

The Studio agent can inspect `{"tool":"mate_technique","kind":"seat_face"}`
or the equivalent for `peg_socket`. This runs two pinned Brain examples with
the installed solver. One must pass and the other must fail the named
constraint. Both results are predictions.

After building, inspect `{"tool":"verify_fit"}` to measure the latest build.
The host chooses the blueprint and GLB. Review → Verify → Assembly fit shows
the limits, prediction and measurement for each pair. A saved measurement
without a current model digest is historical. Recheck after changing any
source, receiver, tolerance or export. An unresolved path cannot pass.

## Reproduce locally

```sh
bluedraft schema --fields constraint_fields.peg_socket,constraint_fields.seat_face
bluedraft solve root.bp.toml --recursive --strict --out-json blueprint.json
bluedraft verify-geo root.bp.toml root_raw.glb --strict
```

In MCP use `load_solve` with recursion and then `verify` in geometry mode on
the same files. `mates` contains predicted limits. `mate_checks` binds the
measured pairs to the solved specification and the SHA-256 of the GLB. Run
the check on the baked output too if it differs. Blueprints without these
constraints keep their original reports.

Run the Studio regression suite with `BD_W3_CLI` set to the absolute path
of the matching native binary.

```sh
node --test tests/typed-mates*.test.mjs
```
