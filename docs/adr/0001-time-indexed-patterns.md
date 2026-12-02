# ADR 0001: Time-indexed patterns for livecoding skel2d

- Status: Accepted
- Date: 2026-12-01

## Context

skel2d animates skeletons with keyframe timelines (`anim` blocks: frames, steps, easing), looped by
`time % duration` per viewport. Edits re-parse the document after a 1 s debounce.

We want a livecoding workflow in the style of Hydra, Strudel and TidalCycles:

- Any animatable value can be a **constant** or a **time-indexed pattern** that loops every **cycle**.
- **Cycle subdivision:** `[0, 20, 0]` splits one cycle into 3 equal slices (`0–1/3`, `1/3–2/3`, `2/3–1`),
  stepping `0 → 20 → 0`.
- **Nested arrays subdivide:** `[0, [20, 35], 0]` fits `20` then `35` into the middle slice.
- **Step vs. continuous:** values can snap (a percussive hit) or ease across each slice (limb motion).
- Patterns are hot-swapped without restarting the clock.
- The same patterns are usable from the skel2d text format and from JavaScript (e.g. inside Hydra).

## Options considered

1. **Reuse Strudel (`@strudel/core` + `@strudel/mini`).** A JS port of Tidal's Pattern model: a pattern
   is a function from a time span to events ("haps") with `whole`/`part` spans. Mini-notation
   (`"0 [20 35] 0"`, `<a b>`, `~`, `*`, `!`, `@`, `?`, `,`) and `sequence(...)` already implement
   the subdivision semantics above, plus a large combinator library
   (`fast`, `slow`, `rev`, `every`, `off`, `sine`, `range`, …). AGPL-3.0, ESM-only.
2. **Our own engine with Tidal semantics.** About 400 lines (`Pattern(query)`, `pure`, `fastcat`, `slowcat`,
   `stack`, signals, a mini-notation parser). No license constraints, but it reimplements well-tested
   work and would drift from Tidal/Strudel over time.
3. **Hydra-style arrays.** Hydra steps through flat arrays at `bpm` with `.fast()`/`.smooth()`. Simple,
   but it has no nesting/subdivision and no cycle model.

## Decision

Use **Strudel's pattern engine (option 1)** as the single time model, isolated in an optional plugin,
`src/skel2d_live.mjs`.

### Time

- One global clock: `cycle = origin_cycle + (now − origin_time) × cps`, with `cps` defaulting to `0.5`
  (Strudel's default).
- Set it with `live 0.5cps` in the document or `setcps(x)` from JS. Changing cps rebases the origin, so the
  phase is continuous.
- Re-evaluation never resets the clock.

### Values → patterns

| Value | Pattern |
| --- | --- |
| number / boolean | `pure(v)` |
| array (nested arrays subdivide) | `sequence(...)` (`reify([...])` would yield a single array-valued hap) |
| string | mini-notation |
| Strudel `Pattern` | used as is |
| function `(cycle) => v` | `signal` |

### Sampling

- Each frame, every binding queries its pattern at the current cycle (a zero-width query) and takes the hap
  whose `whole` contains it. Continuous signals have no `whole` and are used directly.
- The current hap is cached until the cycle leaves its `whole`, so most frames cost no query.
- During a rest (`~`) the last value is held. Before the first event, the property is left untouched.
- Values follow the keyframe conventions: `x`, `y` and `r` (degrees) are offsets from the setup pose,
  `i`/`j` multiply it, slot colors are absolute, and `@` selects an attachment by name.

### Interpolation

- **Step by default** (Tidal semantics).
- `.smooth(easing)` eases from the current hap's value to the value of the hap at its `whole.end`,
  using skel2d's easings (`li` default, `si`, `so`, `sio`).
- It is stored in the hap context, so it survives later time transforms (`fast`, `rev`, …).
- The easing itself can be a pattern (`.smooth("<li sio>")`).
- Rotation eases along the shortest angle. Non-numeric values (attachments, flips) always step.

### Authoring surfaces, one model

skel2d DSL, a new top-level block:

```
live 0.5cps
	arm
		r [0, [20, 35], 0]
		x "0 40".smooth("sio")
	@head
		@ "<open closed>"
```

- Bone properties: `x y r i j s t`. Slot properties: `r g b a @`.
- Bone and slot names resolve with the same shortest-unambiguous-suffix rule as the rest of the format.
- The text after the property is a JS expression with every Strudel export in scope. A trailing
  ` # comment` outside strings is ignored.
- Before evaluation, double-quoted strings are rewritten to `mini("…")` and top-level array literals
  to sequences. That way `"0 1".fast(2)` and `[0, 20].smooth()` work without patching `String`/`Array`,
  and without Strudel's acorn-based transpiler.

JS API, on the plugin's default `LiveSet`:

```js
sk2live.bone("arm").r(sk2live.smooth("sio", [0, [20, 35], 0])).x("0 40")
sk2live.slot("head").attachment("<open closed>")
sk2live.setcps(1)
sk2live.hush()
```

The literal rewrite doesn't apply in plain JS, where strings have no pattern methods. Use
`sk2live.smooth(easing, value)` or Strudel patterns directly.

### Precedence

A live binding replaces its property each frame, after keyframe animations have been applied.

### Evaluation

- Live expressions run **only** on Cmd/Ctrl+Enter, never when a document is loaded from a gist,
  the local session or the debounce. Opening someone's document therefore never executes code.
- Cmd/Ctrl+Enter re-parses the document and replaces all bindings atomically. If any expression fails,
  the previous bindings keep playing and the error is shown with its line number.
- A document without a `live` block clears the bindings.
- The 1 s debounce still rebuilds the skeleton and keyframe animations. Running live bindings carry over
  to the new skeleton by name.
- A pattern that throws at query time is removed and the error is shown.

### Loading

- An importmap in `index.html` maps `@strudel/core`, `@strudel/mini` and `fraction.js` to exact
  jsDelivr dist files, so the browser and Node tests (`node_modules`) resolve the same bare imports,
  and Strudel and the plugin share one `Pattern` class. There is no bundler.
- A module script exposes the plugin as `window.sk2live` and hands its `LiveSet` to the app.
- Strudel is pinned to **1.2.5**: `@strudel/core@1.2.6` cannot be imported because its new
  `@kabelsalat/web` dependency does not export `SalatRepl`.

### Hydra

Hydra running on the same page as skel2d drives skeletons through the same JS API and uses the app canvas
as a source (`s0.init({src: app.dom.canvas})`). `LiveSet` takes an injectable clock (`new LiveSet({now})`),
e.g. one derived from Hydra's `time`. `@strudel/hydra`'s `H()` is the precedent for the reverse direction.

In the standalone Hydra editor, `src/skel2d_hydra.js` loads skel2d and the plugin with `loadScript`. It
resolves Strudel from jsDelivr's `+esm` builds pinned to the same version, instead of the importmap, and renders
to a transparent canvas for `s0.init`. See the README section "Using skel2d inside Hydra".

## Consequences

Positive

- Exact Tidal/Strudel semantics and a mini-notation that livecoders already know, plus Strudel's
  combinator library for free.
- DSL, JS and Hydra share one pattern model.
- Patterns are plain document text, so session storage and gist save/load work unchanged.

Negative, with the chosen resolution

- **AGPL-3.0 dependency.** Strudel is imported only by the optional plugin. Core skel2d scripts never
  import it and work fully without it: Cmd/Ctrl+Enter then reports that live patterns are unavailable.
- **ESM-only library in a classic-script app.** Resolved with the importmap and module bridge.
  Livecoding requires a browser with importmap support.
- **Per-frame query cost** (Strudel uses rational time). Resolved by the per-binding hap cache.
- **No built-in interpolation between haps.** Resolved by the plugin's `.smooth()`, described above.
- **String/array methods** in expressions. Resolved by the literal rewrite, so no transpiler is needed and
  built-in prototypes are untouched, which keeps Hydra's own array extensions intact.
- **API churn.** Exact version pins in the importmap and `package.json`, upgraded deliberately.
- **Shared Pattern prototype.** The plugin adds `Pattern.prototype.smooth` only if Strudel does not define one.

Verification: `npm test` (`test/live.test.mjs`) covers subdivision, nested arrays, mini-notation,
step vs. smooth, alternation across cycles, angle wrapping, the literal rewrite, phase continuity across cps
changes and re-evaluation, atomic failed evaluation, and parsing a `live` block that drives a real `sk2.Skeleton`.
Browser behaviour (CDN importmap, Cmd+Enter, highlighting) was checked in Chrome.

## Out of scope (follow-up issues)

- Licensing alignment with upstream urraka/skel2d and the AGPL plugin
- Syncing the live clock with an external Strudel/Tidal session
- Additive / blend mode for live bindings
- Patternable attachment shape properties and slot color `c`
- Strudel upgrade policy (pinned at 1.2.5)
- Multiple independent skeletons and `anim` playback in the standalone Hydra renderer
