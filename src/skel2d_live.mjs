// Time-indexed (Strudel/Tidal) patterns for skel2d. See docs/adr/0001-time-indexed-patterns.md.
// This module is the only place that imports Strudel; core skel2d scripts never depend on it.

import * as strudel from "@strudel/core";
import { mini } from "@strudel/mini";

const { Pattern, pure, sequence, signal, silence, isPattern } = strudel;

const Pi = Math.PI;
const Pi2 = Pi / 2;

export const easings = {
	li: (x) => x,
	si: (x) => 1 - Math.sin(Pi2 + x * Pi2),
	so: (x) => Math.sin(x * Pi2),
	sio: (x) => 0.5 + 0.5 * Math.sin(x * Pi - Pi2)
};

const bone_props = { x: "x", y: "y", r: "rot", i: "sx", j: "sy", s: "flipx", t: "flipy" };
const slot_props = { r: "r", g: "g", b: "b", a: "a", "@": "attachment" };
const bone_aliases = { rot: "rot", sx: "sx", sy: "sy", flipx: "flipx", flipy: "flipy" };

// --- values -> patterns ---

function convert(value)
{
	if (typeof value === "string")
		return mini(value);

	if (Array.isArray(value))
		return value.map(convert);

	return value;
}

export function toPattern(value)
{
	if (isPattern(value))
		return value;

	if (value === null || value === undefined)
		return silence;

	if (Array.isArray(value))
		return sequence(...value.map(convert));

	if (typeof value === "string")
		return mini(value);

	if (typeof value === "function")
		return signal(value);

	return pure(value);
}

export function smooth(easing, value)
{
	return toPattern(value).smooth(easing);
}

if (!("smooth" in Pattern.prototype))
{
	Pattern.prototype.smooth = function(easing)
	{
		const ease = easing === undefined ? "li" : easing;
		return this.withContext((ctx) => ({ ...ctx, sk2_ease: ease }));
	};
}

// --- source rewriting ---

const ident_char = /[\w$]/;

// Rewrites double-quoted strings to mini("...") and top-level array literals to sequences so that
// `"0 [20 35] 0".fast(2)` and `[0, [20, 35], 0].smooth()` work without patching String/Array.
export function rewrite(src)
{
	let out = "";
	let prev = "";
	const brackets = [];
	const n = src.length;

	for (let i = 0; i < n; i++)
	{
		const ch = src[i];

		if (ch === '"')
		{
			let j = i + 1;
			let text = "";

			while (j < n && src[j] !== '"')
			{
				if (src[j] === "\\" && j + 1 < n)
					text += src[++j];
				else
					text += src[j];

				j++;
			}

			if (j >= n)
				throw new SyntaxError("unterminated string");

			out += "__sk2_mini(" + JSON.stringify(text) + ")";
			prev = ")";
			i = j;
		}
		else if (ch === "'" || ch === "`")
		{
			let j = i + 1;

			while (j < n && src[j] !== ch)
				j += src[j] === "\\" ? 2 : 1;

			out += src.substring(i, j + 1);
			prev = ch;
			i = j;
		}
		else if (ch === "[")
		{
			const is_literal = !(ident_char.test(prev) || prev === ")" || prev === "]" || prev === "'" || prev === "`");
			const top = is_literal && !brackets.some((b) => b !== "index");

			brackets.push(top ? "top" : is_literal ? "literal" : "index");
			out += top ? "__sk2_seq([" : "[";
			prev = ch;
		}
		else if (ch === "]")
		{
			out += brackets.pop() === "top" ? "])" : "]";
			prev = ch;
		}
		else
		{
			out += ch;

			if (!/\s/.test(ch))
				prev = ch;
		}
	}

	return out;
}

const reserved = new Set(("break case catch class const continue debugger default delete do else " +
	"export extends false finally for function if import in instanceof new null return super switch " +
	"this throw true try typeof var void while with yield let static enum await implements package " +
	"protected interface private public arguments eval").split(" "));

let scope = null;

function get_scope()
{
	if (scope === null)
	{
		const entries = new Map(Object.entries(strudel).filter(([k]) => /^[A-Za-z_$][\w$]*$/.test(k) && !reserved.has(k)));

		entries.set("mini", mini).set("smooth", smooth).set("__sk2_mini", mini).set("__sk2_seq", toPattern);
		scope = { names: [...entries.keys()], values: [...entries.values()] };
	}

	return scope;
}

export function compile(expr)
{
	const { names, values } = get_scope();
	const fn = new Function(...names, '"use strict";\nreturn (' + rewrite(expr) + "\n);");

	return toPattern(fn(...values));
}

// --- sampling ---

function hap_at(pattern, cycle)
{
	const haps = pattern.queryArc(cycle, cycle);

	for (const hap of haps)
	{
		if (!hap.whole)
			return hap;

		if (hap.whole.begin.valueOf() <= cycle && cycle < hap.whole.end.valueOf())
			return hap;
	}

	return null;
}

function resolve_ease(hap, pattern_begin)
{
	let ease = hap.context && hap.context.sk2_ease;

	if (isPattern(ease))
	{
		const h = hap_at(ease, pattern_begin);
		ease = h ? h.value : null;
	}

	return typeof ease === "string" && ease in easings ? easings[ease] : null;
}

export function lerp(a, b, p)
{
	return a + (b - a) * p;
}

export function lerp_angle(a, b, p)
{
	let d = ((b - a) % 360 + 540) % 360 - 180;
	return a + d * p;
}

export class Binding
{
	constructor(pattern, angular)
	{
		this.pattern = pattern;
		this.angular = !!angular;
		this.cache = null;
	}

	// Returns the value at `cycle`, or undefined during a rest (callers hold the last value).
	sample(cycle)
	{
		let c = this.cache;

		if (c === null || cycle < c.begin || cycle >= c.end)
		{
			const hap = hap_at(this.pattern, cycle);

			if (hap === null)
			{
				this.cache = null;
				return undefined;
			}

			if (!hap.whole)
			{
				this.cache = null;
				return hap.value;
			}

			c = this.cache = {
				begin: hap.whole.begin.valueOf(),
				end: hap.whole.end.valueOf(),
				value: hap.value,
				ease: resolve_ease(hap, hap.whole.begin.valueOf()),
				next: hap.value
			};

			if (c.ease !== null)
			{
				const next = hap_at(this.pattern, c.end);

				if (next !== null)
					c.next = next.value;
			}
		}

		if (c.ease === null || typeof c.value !== "number" || typeof c.next !== "number")
			return c.value;

		const p = c.ease((cycle - c.begin) / (c.end - c.begin));

		return this.angular ? lerp_angle(c.value, c.next, p) : lerp(c.value, c.next, p);
	}
}

// --- live set ---

function find_name(list, name)
{
	let result = -1;
	let matches = 0;

	for (let i = 0; i < list.length; i++)
	{
		if (("skeleton." + list[i].name).endsWith(name))
		{
			matches++;
			result = i;
		}
	}

	return matches === 1 ? result : -1;
}

function to_bool(v)
{
	return v === true || v === "true" || v === 1;
}

function normalize_angle(theta)
{
	while (theta > Pi) theta -= 2 * Pi;
	while (theta < -Pi) theta += 2 * Pi;
	return theta;
}

function prop_for(target, prop)
{
	if (target === "bone")
		return bone_props[prop] || bone_aliases[prop] || null;

	return slot_props[prop] || (prop === "attachment" ? "attachment" : null);
}

export class LiveSet
{
	constructor(options)
	{
		const now = options && options.now;

		this.now = now || (() => performance.now() / 1000);
		this.cps = 0.5;
		this.origin_time = this.now();
		this.origin_cycle = 0;
		this.bindings = new Map();
		this.held = new Map();
		this.resolved = new WeakMap();
		this.onchange = null;
		this.onerror = null;
	}

	get active()
	{
		return this.bindings.size > 0;
	}

	cycle()
	{
		return this.origin_cycle + (this.now() - this.origin_time) * this.cps;
	}

	setcps(cps)
	{
		cps = Number(cps);

		if (!(cps > 0))
			throw new RangeError("cps must be a positive number");

		this.origin_cycle = this.cycle();
		this.origin_time = this.now();
		this.cps = cps;
	}

	key(target, name, prop)
	{
		const p = prop_for(target, prop);

		if (p === null)
			throw new Error(`unknown ${target} property "${prop}"`);

		return target + ":" + name + ":" + p;
	}

	make_binding(target, name, prop, pattern)
	{
		const p = prop_for(target, prop);
		const binding = new Binding(pattern, target === "bone" && p === "rot");

		binding.target = target;
		binding.name = name;
		binding.prop = p;

		return binding;
	}

	set(target, name, prop, value)
	{
		const key = this.key(target, name, prop);

		if (value === null || value === undefined)
			this.bindings.delete(key);
		else
			this.bindings.set(key, this.make_binding(target, name, prop, toPattern(value)));

		this.changed();
	}

	// Atomically replaces all bindings with the parsed `live` block; throws (keeping the current
	// bindings) if any expression fails to compile.
	evaluate(live)
	{
		const next = new Map();
		const items = live && live.bindings ? live.bindings : [];

		for (const item of items)
		{
			let pattern;

			try
			{
				pattern = compile(item.expr);
			}
			catch (err)
			{
				const e = new Error((item.line ? `line ${item.line}: ` : "") + err.message);
				e.cause = err;
				throw e;
			}

			next.set(this.key(item.target, item.name, item.prop), this.make_binding(item.target, item.name, item.prop, pattern));
		}

		if (live && live.cps)
			this.setcps(live.cps);

		this.bindings = next;
		this.changed();
	}

	hush()
	{
		this.bindings = new Map();
		this.changed();
	}

	changed()
	{
		if (this.onchange)
			this.onchange();
	}

	resolve(skeleton, binding)
	{
		let map = this.resolved.get(skeleton);

		if (!map)
			this.resolved.set(skeleton, map = new Map());

		const key = binding.target + ":" + binding.name;

		if (!map.has(key))
		{
			const list = binding.target === "bone" ? skeleton.bones : skeleton.slots;
			map.set(key, find_name(list, binding.name));
		}

		return map.get(key);
	}

	apply(skeleton, cycle)
	{
		if (cycle === undefined)
			cycle = this.cycle();

		for (const [key, binding] of this.bindings)
		{
			let value;

			try
			{
				value = binding.sample(cycle);
			}
			catch (err)
			{
				this.bindings.delete(key);

				if (this.onerror)
					this.onerror(err, binding);

				continue;
			}

			if (value === undefined)
				value = this.held.get(key);
			else
				this.held.set(key, value);

			if (value === undefined)
				continue;

			const index = this.resolve(skeleton, binding);

			if (index < 0)
				continue;

			if (binding.target === "bone")
				apply_bone(skeleton.bones[index], binding.prop, value);
			else
				apply_slot(skeleton, skeleton.slots[index], binding.prop, value);
		}
	}
}

function apply_bone(bone, prop, v)
{
	const cur = bone.current_state;
	const def = bone.initial_state;

	switch (prop)
	{
		case "x": cur.x = def.x + Number(v); break;
		case "y": cur.y = def.y + Number(v); break;
		case "rot": cur.rot = normalize_angle(def.rot + Number(v) / 180 * Pi); break;
		case "sx": cur.sx = def.sx * Number(v); break;
		case "sy": cur.sy = def.sy * Number(v); break;
		case "flipx": cur.flipx = to_bool(v); break;
		case "flipy": cur.flipy = to_bool(v); break;
	}
}

function apply_slot(skeleton, slot, prop, v)
{
	const cur = slot.current_state;

	if (prop === "attachment")
	{
		const index = skeleton.skins[0].find_attachment(slot.name + "." + v);

		if (index >= 0)
			cur.attachment = index;
	}
	else
	{
		cur[prop] = Number(v);
	}
}

// --- default instance + JS API (usable from the console or a Hydra editor on the same page) ---

export const live = new LiveSet();

function builder(target, name, props)
{
	const api = {};

	for (const prop of props)
	{
		api[prop] = (value) => {
			live.set(target, name, prop, value);
			return api;
		};
	}

	return api;
}

export function bone(name)
{
	return builder("bone", name, [...Object.keys(bone_props), ...Object.keys(bone_aliases)]);
}

export function slot(name)
{
	return builder("slot", name, ["r", "g", "b", "a", "attachment"]);
}

export function setcps(cps)
{
	live.setcps(cps);
}

export function hush()
{
	live.hush();
}
