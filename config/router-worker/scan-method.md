# Deepening method

The method of the Architect's deepening scan (ADR 0011, amendment of 2026-12-15). A kit-written excerpt of
mattpocock/skills at 295a2de07ad67c3a37665d2784377a030dcffac4, MIT, vendored under `agents/skill-packs/matt/`.
Each file it was taken from, with the SHA-256 the lock pins (`tests/router-worker-scan.test.mjs` fails when the
lock's digest changes and this list does not: review this excerpt against the new file first):

- skills/engineering/improve-codebase-architecture/SKILL.md sha256:8617e4fe3fcbf5d5bcdd21999165cf72573c25b61e545779c84acdd76c8309f2
- skills/engineering/codebase-design/SKILL.md sha256:2c20617f87ec8af6a434859f381b2f061a69b530444e74eb39e78bb016a6d1e2
- skills/engineering/codebase-design/DEEPENING.md sha256:f3dd099ce99289bd213914d8ee3e2429b78309c3957ca4583f7659551b1d53c1

## Aim

Find **deepening opportunities**: refactors that turn shallow modules into deep ones, for testability and
navigability. The scan looks for patterns that built up across many tickets, such as the same closure repeated
or the same normalisation written in several files. A departure from the declared architecture is not a
candidate here: the periodic review reports those.

## Vocabulary

Use these terms exactly; do not substitute "component", "service", "API" or "boundary".

- **Module**: anything with an interface and an implementation: a function, a class, a package, a slice.
- **Interface**: everything a caller must know to use the module correctly: the signature, and also invariants,
  ordering constraints, error modes, required configuration and performance characteristics.
- **Implementation**: the body of code inside a module.
- **Depth**: leverage at the interface: how much behaviour a caller or a test can exercise per unit of interface it
  has to learn. A module is **deep** when much behaviour sits behind a small interface, **shallow** when the
  interface is nearly as complex as the implementation.
- **Seam**: the place where a module's interface lives, where behaviour can be altered without editing in place.
- **Adapter**: a concrete thing that satisfies an interface at a seam.
- **Leverage**: what callers get from depth: more capability per unit of interface learned.
- **Locality**: what maintainers get from depth: change, bugs, knowledge and verification concentrate in one place.

## Principles

- Depth is a property of the interface, not of the implementation. A deep module may be built of small parts
  that are not part of its interface.
- **The deletion test.** Imagine deleting the module. If complexity vanishes, it was a pass-through. If
  complexity reappears across its callers, it was earning its keep. Apply it to anything you suspect is
  shallow: a "yes, deleting it would concentrate complexity" is the signal you want.
- **The interface is the test surface.** Callers and tests cross the same seam. Wanting to test past the
  interface means the module is probably the wrong shape.
- **One adapter means a hypothetical seam; two adapters mean a real one.** Do not propose a seam unless something
  actually varies across it.

## Where to look

Start from the modules the brief lists: they changed most over the tickets since the last scan, and deepening
pays off where code keeps changing. From there follow interfaces, direct callers, dependencies and related tests.
Note where you meet friction:

- Where does understanding one concept require bouncing between many small modules?
- Where is a module shallow, its interface nearly as complex as its implementation?
- Where were pure functions extracted only for testability, while the real bugs hide in how they are called?
- Where do tightly coupled modules leak across their seams?
- Which parts are untested, or hard to test through their current interface?

## Dependencies of a candidate

Classify the dependencies of the cluster you would deepen; the category says how the deepened module is tested:

1. **In-process**: pure computation, in-memory state, no I/O. Always deepenable: merge the modules and test
   through the new interface.
2. **Local-substitutable**: dependencies with a local stand-in (an in-memory filesystem, an embedded database).
   Deepenable when the stand-in exists; the seam stays internal.
3. **Remote but owned**: the team's own services across a network. Define a port at the seam; the transport is an
   injected adapter, in memory for tests.
4. **True external**: third-party services. The deepened module takes them as an injected port; tests give a mock
   adapter.

Keep internal seams internal: do not expose them through the interface because tests use them. New tests go at
the deepened module's interface and assert observable outcomes, so they survive internal refactors.

## What to report

Report only candidates you would rate **Strong**; leave out what is only worth exploring or speculative. Do not
raise again what a listed ADR or an earlier rejected candidate settles. Describe each change in plain words; do
not design its interface. When nothing is Strong, say so: "none" is a good result.
