import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

import { LiveSet, Binding, compile, rewrite, lerp_angle } from "../src/skel2d_live.mjs";

const at = (expr, cycle) => new Binding(compile(expr)).sample(cycle);
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

function load_skel2d()
{
	const ctx = vm.createContext({});

	for (const file of ["skel2d_core.js", "skel2d_parser.js"])
		vm.runInContext(readFileSync(new URL("../src/" + file, import.meta.url), "utf8"), ctx);

	return ctx;
}

test("flat array splits the cycle into equal steps", () => {
	assert.deepEqual([0.1, 0.4, 0.9, 1.2].map((c) => at("[0, 20, 0]", c)), [0, 20, 0, 0]);
});

test("nested arrays and mini-notation subdivide the slice", () => {
	for (const expr of ["[0, [20, 35], 0]", '"0 [20 35] 0"'])
		assert.deepEqual([0.2, 0.4, 0.55, 0.8].map((c) => at(expr, c)), [0, 20, 35, 0]);
});

test("smooth eases from each value to the next across its slice", () => {
	close(at('"0 [20 35] 0".smooth()', 5 / 12), 27.5);
	close(at("[0, 20].smooth('so')", 0.25), 20 * Math.sin(Math.PI / 4));
	assert.equal(at('"0 [20 35] 0"', 5 / 12), 20);
});

test("smooth crosses cycle boundaries with alternation", () => {
	close(at('"<0 10>".smooth()', 0.5), 5);
	close(at('"<0 10>".smooth()', 1.5), 5);
});

test("rotation smoothing takes the shortest path", () => {
	close(lerp_angle(170, -170, 0.5), 180);
	close(lerp_angle(-170, 170, 0.25), -175);
});

test("rewrite leaves index access and other string kinds alone", () => {
	assert.equal(rewrite("a[0]"), "a[0]");
	assert.equal(rewrite("'x'"), "'x'");
	assert.equal(rewrite('[1, [2, "3 4"]]'), '__sk2_seq([1, [2, __sk2_mini("3 4")]])');
	assert.equal(rewrite('"a".fast(2)'), '__sk2_mini("a").fast(2)');
});

test("cps changes and re-evaluation keep the phase", () => {
	let t = 0;
	const live = new LiveSet({ now: () => t });

	t = 4;
	close(live.cycle(), 2);
	live.setcps(1);
	close(live.cycle(), 2);
	t = 5;
	close(live.cycle(), 3);
	live.evaluate({ bindings: [{ target: "bone", name: "a", prop: "x", expr: "1" }] });
	close(live.cycle(), 3);
});

test("failed evaluation keeps the previous bindings", () => {
	const live = new LiveSet({ now: () => 0 });

	live.evaluate({ bindings: [{ target: "bone", name: "a", prop: "x", expr: "[1, 2]" }] });
	assert.throws(() => live.evaluate({ bindings: [{ target: "bone", name: "a", prop: "x", expr: "[1,", line: 7 }] }), /line 7/);
	assert.equal(live.bindings.size, 1);
});

test("live block drives skeleton bones and slots end to end", () => {
	const { skel2d_parse, sk2 } = load_skel2d();
	const data = skel2d_parse([
		"skeleton",
		"\tbody.arm r10 x5",
		"\t\t@[open] :circle d10",
		"\t\t@[closed] :circle d20",
		"",
		"live 2cps",
		"\tarm",
		"\t\tr [0, [20, 35], 0]  # comment",
		"\t\tx \"~ 3\"",
		"\t@arm",
		"\t\t@ \"<open closed>\"",
		"\t\tq 1",
		""
	].join("\n"));

	assert.equal(data.live.cps, 2);
	assert.deepEqual(JSON.parse(JSON.stringify(data.live.bindings.map((b) => [b.target, b.name, b.prop, b.expr, b.line]))), [
		["bone", "arm", "r", "[0, [20, 35], 0]", 8],
		["bone", "arm", "x", "\"~ 3\"", 9],
		["slot", "arm", "@", "\"<open closed>\"", 11]
	]);

	const skeleton = new sk2.Skeleton(data.skeleton);
	const bone = skeleton.bones[skeleton.find_bone("body.arm")];
	const slot = skeleton.slots[0];
	const live = new LiveSet({ now: () => 0 });

	live.evaluate(data.live);

	const frame = (cycle) => { skeleton.reset(); live.apply(skeleton, cycle); };

	frame(0.25);
	close(bone.current_state.rot * 180 / Math.PI, 10);
	assert.equal(bone.current_state.x, 5, "no value before the first event");
	frame(0.55);
	close(bone.current_state.rot * 180 / Math.PI, 45);
	assert.equal(bone.current_state.x, 8);
	frame(1.25);
	assert.equal(bone.current_state.x, 8, "rests hold the last value");
	assert.equal(slot.current_state.attachment, skeleton.skins[0].find_attachment(slot.name + ".closed"));
});
