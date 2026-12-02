// Standalone skel2d renderer for Hydra (or any page): renders a skel2d document with its `live`
// patterns to an offscreen canvas that can be used as a Hydra source.
//
//   await loadScript("https://<host>/src/skel2d_hydra.js")
//   sk = await skel2d(`skeleton ...`)
//   s0.init({src: sk.canvas})
//   src(s0).out()

(function(scope) {

var base = document.currentScript ? document.currentScript.src.replace(/[^\/]*$/, "") : scope.SKEL2D_BASE;
var strudel_urls = {
	"@strudel/core": "https://cdn.jsdelivr.net/npm/@strudel/core@1.2.5/+esm",
	"@strudel/mini": "https://cdn.jsdelivr.net/npm/@strudel/mini@1.2.5/+esm"
};
var ready = null;

function load_script(url)
{
	return new Promise(function(resolve, reject) {
		var script = document.createElement("script");
		script.src = url;
		script.onload = resolve;
		script.onerror = function() { reject(new Error("skel2d: failed to load " + url)); };
		document.head.appendChild(script);
	});
}

// skel2d_live.mjs imports Strudel by bare name (resolved by an importmap in index.html); pages
// without that importmap get the same exact versions from jsDelivr's +esm builds instead
async function load_live()
{
	var response = await fetch(base + "skel2d_live.mjs");

	if (!response.ok)
		throw new Error("skel2d: failed to load " + base + "skel2d_live.mjs");

	var source = (await response.text()).replace(/from\s+"(@strudel\/[a-z]+)"/g, function(m, name) {
		return 'from "' + strudel_urls[name] + '"';
	});

	var url = URL.createObjectURL(new Blob([source], {type: "text/javascript"}));

	try { return await import(url); }
	finally { URL.revokeObjectURL(url); }
}

async function load()
{
	var scripts = ["gfx.js", "gfx_path.js", "skel2d_core.js", "skel2d_render.js", "skel2d_parser.js"];

	if (typeof scope.skel2d_parse !== "function")
		for (var i = 0; i < scripts.length; i++)
			await load_script(base + scripts[i]);

	return load_live();
}

function Instance(live, options)
{
	options = options || {};

	this.canvas = document.createElement("canvas");
	this.canvas.width = options.width || scope.innerWidth;
	this.canvas.height = options.height || scope.innerHeight;
	this.zoom = options.zoom || 1;
	this.x = options.x || 0;
	this.y = options.y || 0;
	this.background = options.background || [0, 0, 0, 0];
	this.skeleton = null;
	this.live = live.live;
	this.bone = live.bone;
	this.slot = live.slot;
	this.setcps = live.setcps;
	this.hush = live.hush;
	this.live.onerror = function(err) { console.error("skel2d live:", err.message); };

	this.gfx = gfx_create_context(this.canvas, {antialias: false, preserveDrawingBuffer: true});
	this.renderer = new SkeletonRenderer(this.gfx);
	this.renderer.show_bones = false;
	this.projection = mat3();
	this.frame = this.draw.bind(this);
	this.running = true;

	requestAnimationFrame(this.frame);
}

// replaces the skeleton and the live patterns (an empty or missing live block stops them)
Instance.prototype.set = function(source)
{
	var data = skel2d_parse(source);

	this.skeleton = new sk2.Skeleton(data.skeleton);
	this.live.evaluate(data.live);

	return this;
}

Instance.prototype.draw = function()
{
	if (!this.running)
		return;

	var gfx = this.gfx;
	var w = this.canvas.width;
	var h = this.canvas.height;
	var s = this.zoom;
	var bg = this.background;

	gfx.viewport(0, 0, w, h);
	gfx.projection(mat3ortho(0, w, 0, h, this.projection));
	gfx.clear_color(bg[0], bg[1], bg[2], bg[3]);
	gfx.clear();

	if (this.skeleton)
	{
		this.skeleton.reset();

		if (this.live.active)
			this.live.apply(this.skeleton, this.live.cycle());

		this.skeleton.update_transform();
		this.renderer.draw(this.skeleton, 0.5 * w / s + this.x, 0.5 * h / s + this.y, s, 0);
	}

	requestAnimationFrame(this.frame);
}

Instance.prototype.stop = function()
{
	this.running = false;
	this.hush();
}

// skel2d(source, {width, height, zoom, x, y, background: [r, g, b, a]}) -> Promise<Instance>
scope.skel2d = async function(source, options)
{
	ready = ready || load();

	var instance = new Instance(await ready, options);

	if (source)
		instance.set(source);

	return instance;
};

}(this));
