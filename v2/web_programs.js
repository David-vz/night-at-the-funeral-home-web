// Goes into the page of a web build, ahead of the engine. tools/web_programs.mjs puts it there, together with the list it reads.
// The engine builds its shader programs one after another and waits for each. On Windows that takes over a minute. This makes it far quicker:
// - A browser can build many at the same time, so it is asked for them as soon as the page opens, while the game is still loading. When the
//   engine wants a program, it gets the one that is already there.
// - The engine builds every material first for a game with light maps. This one has none, so nothing is ever drawn with those. They are left out.
//   Should one be drawn with after all, it's missing in the picture. The browser remembers that, and from its next start on nothing is left out.
// - It builds a material once more for every mix of lamps, sun and fog it meets. A program that can do them all draws the same picture,
//   because the engine also tells it how many lamps there are and whether there is fog. So all those mixes share one.
// A program that isn't in the list is built the engine's own way. So a list that is out of date costs time and nothing else.
(() => {
  "use strict";
  // listed: wanted before the title. later: wanted in play. taken: handed to the engine. skipped: left out. own: built the engine's way.
  const count = { listed: 0, later: 0, taken: 0, skipped: 0, own: 0 };
  // The game asks how many are left to build before the title, and says when it has drawn everything once. built() is the share that is there,
  // for the page's line. rest() is how many are left after the title, and rest(1) how many of those the first round needs. missed: how the sources
  // begin that weren't in the list.
  const state = window.programs = { count, missed: [], warm: 0, left: () => 0, built: () => 0, rest: () => 0, hurry() {}, done() { state.warm ||= performance.now(); } };
  const list = fetch("index.programs.json").then((r) => r.text());
  // A number made from a text, to know it by.
  const { imul } = Math, sum = (t) => { let a = 5381, b = 52711; for (let i = 0; i < t.length; i++) { const c = t.charCodeAt(i); a = imul(a, 33) ^ c; b = imul(b, 31) ^ c; } return (a >>> 0) * 1048576 + (b & 1048575); };
  // The browser needs a moment for the graphics card, and the page stands still meanwhile. So it is drawn first.
  const page = new Promise((ok) => { const f = () => { requestAnimationFrame(() => setTimeout(ok)); setTimeout(ok, 500); }; document.readyState === "loading" ? addEventListener("DOMContentLoaded", f) : f(); });
  // Without a list or without WebGL 2 this does nothing, and the engine says itself what is wrong.
  Promise.all([list, page]).then(([t]) => { const l = JSON.parse(t), gl = document.getElementById("canvas").getContext("webgl2", l.context); if (gl) start(gl, l, String(sum(t))); }).catch(() => { state.built = () => undefined; });

  function start(gl, { lines, sources, programs, shared }, number) {
    const real = {}; for (const name of ["createProgram", "createShader", "shaderSource", "compileShader", "getShaderParameter", "getShaderInfoLog", "attachShader", "detachShader", "getAttachedShaders", "deleteShader",
      "transformFeedbackVaryings", "linkProgram", "getProgramParameter", "useProgram", "deleteProgram", "getActiveUniform"]) real[name] = gl[name].bind(gl);
    const finished = gl.getExtension("KHR_parallel_shader_compile")?.COMPLETION_STATUS_KHR;

    // Each source is pieces of one long list of lines: where a piece begins and how many lines it has. The engine writes two things
    // differently from one browser to the next, and so must this.
    const vertices = new Set(programs.map((p) => p[0])), views = gl.getSupportedExtensions().some((e) => e.includes("multiview")), small = gl.getParameter(gl.MAX_UNIFORM_BLOCK_SIZE) < 65536;
    const VIEWS = "#if defined(GL_OVR_multiview2)\n#extension GL_OVR_multiview2 : require\n#elif defined(GL_OVR_multiview)\n#extension GL_OVR_multiview : require\n#endif\n";
    const text = (i) => {
      const all = [], pieces = sources[i]; for (let n = 0; n < pieces.length; n += 2) for (let k = 0; k < pieces[n + 1]; k++) all.push(lines[pieces[n] + k]);
      let t = all.join("\n"); if (views) t = t.replace("#define EMULATE_MULTIVIEW\n", `${VIEWS}${vertices.has(i) ? "layout(num_views=2) in;\n" : ""}#define ViewIndex gl_ViewID_OVR\n`);
      return small ? t.replace("#define MAX_LIGHTS 256\n", "#define MAX_LIGHTS 64\n") : t;
    };
    // The list's number is kept in this browser once something was drawn with a program that was left out. It counts for that list only.
    const kept = (f) => { try { return f(localStorage); } catch { return null; } }, NOTE = "night-v2-programs", all = kept((s) => s.getItem(NOTE)) === number;
    // All of them written out are tens of megabytes, so only a number made from each is kept.
    const numbers = new Map(), find = (t) => { const i = numbers.get(sum(t)); return i !== undefined && text(i) === t ? i : -1; };
    let known = 0; const learn = () => numbers.set(sum(text(known)), known++);
    // What the engine asks for, seen from the options it writes first. scene: draws the rooms and what's in them. never: for light maps.
    const look = (source) => {
      let head = source.slice(0, 2000); const on = (name) => head.includes(`#define ${name}\n`), scene = head.includes("#define MAX_FORWARD_LIGHTS "), never = !all && scene && !on("DISABLE_LIGHTMAP");
      if (scene && !never && !head.includes("\n#define MODE_RENDER_DEPTH")) for (const name of shared[on("BASE_PASS") ? "base" : "added"]) head = head.replace(`#define ${name}\n`, ""); // Without these it can do every mix.
      return { scene, never, id: never ? -1 : find(head + source.slice(2000)) };
    };

    const build = (vertex, fragment, varyings) => {
      const p = real.createProgram();
      for (const [kind, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
        const s = real.createShader(kind); real.shaderSource(s, source); real.compileShader(s); real.attachShader(p, s); real.deleteShader(s); // It goes when the program lets go of it.
      }
      if (varyings) real.transformFeedbackVaryings(p, ...varyings);
      real.linkProgram(p); return p;
    };
    const key = (vertex, fragment, varyings) => `${vertex} ${fragment} ${varyings ? JSON.stringify(varyings) : ""}`;
    const waiting = new Map(), queue = [], later = []; let building = [], ahead = [];
    for (const [vertex, fragment, when, varyings] of programs) {
      const one = { vertex, fragment, varyings, when, made: null }, k = key(vertex, fragment, varyings);
      (waiting.get(k) ?? waiting.set(k, []).get(k)).push(one); (when ? later : queue).push(one);
    }
    count.listed = queue.length; count.later = later.length;
    // The engine hands everything it knows about the picture to vertex_shader() by value, and Windows' compiler writes out every number of it, each
    // time. As another name for the same block it costs nothing. What's worked out with it is the same.
    const GIVEN = ["void vertex_shader(", "\t\tSceneData scene_data_input,\n", "\t\t\tscene_data_block.data,\n"];
    const shorter = (t) => (!t.includes("#define RENDER_MOTION_VECTORS\n") && GIVEN.every((g) => t.split(g).length === 2)
      ? t.replace(GIVEN[1], "").replace(GIVEN[2], "").replace(GIVEN[0], `#define scene_data_input scene_data_block.data\n${GIVEN[0]}`) : t);
    const make = (one) => (one.made ??= build(shorter(text(one.vertex)), text(one.fragment), one.varyings));
    const ready = (p) => { if (real.getProgramParameter(p, finished) === false) return false; for (const s of real.getAttachedShaders(p) ?? []) real.detachShader(p, s); return true; }; // Its sources aren't needed any more. One that the engine threw away says null, and nobody waits for it.
    // A few at a time, so the page can still draw its line. The engine needs seconds to load, so the numbers are there in time.
    const more = () => { for (const end = performance.now() + 8; performance.now() < end;) if (queue.length) building.push(make(queue.shift())); else if (known < sources.length) learn(); else return; setTimeout(more); };
    more();

    // What the engine gets for a program that is left out. It only asks where the uniforms are, and there are none.
    let empty; const nothing = () => (empty ??= build("#version 300 es\nvoid main() { gl_Position = vec4(0.0); }", "#version 300 es\nprecision mediump float; out vec4 c; void main() { c = vec4(0.0); }"));
    // It takes one of those up at its start without drawing. Only a draw would show that leaving it out was wrong.
    const draws = ["drawArrays", "drawElements", "drawArraysInstanced", "drawElementsInstanced", "drawRangeElements"]; let watching = false, told = false;
    const tell = () => { if (told) return; told = true; console.error("ERROR: web_programs.js left out a program that is drawn with after all"); kept((s) => s.setItem(NOTE, number)); };
    const watch = (on) => { watching = on; for (const name of draws) if (on) { const f = gl[name].bind(gl); gl[name] = (...a) => { tell(); f(...a); }; } else delete gl[name]; };

    // From here on the engine's own calls. A source we know isn't compiled until it turns out that nobody made its program.
    const settle = (s) => { if (s.source !== undefined) { real.shaderSource(s, s.source); real.compileShader(s); s.source = undefined; } return s; };
    gl.createShader = (kind) => { const s = real.createShader(kind); if (s) s.kind = kind; return s; };
    gl.shaderSource = (s, source) => { while (known < sources.length) learn(); s.look = look(source); s.head = source.slice(0, 1200); if (s.look.id < 0 && !s.look.never) real.shaderSource(s, source); else s.source = source; };
    gl.compileShader = (s) => { if (s.source === undefined) real.compileShader(s); };
    gl.getShaderParameter = (s, what) => (s.source !== undefined && what === gl.COMPILE_STATUS ? true : real.getShaderParameter(settle(s), what));
    gl.getShaderInfoLog = (s) => real.getShaderInfoLog(settle(s));
    gl.attachShader = (p, s) => { (p.parts ??= []).push(s); };
    gl.transformFeedbackVaryings = (p, names, mode) => { p.varyings = [names, mode]; };
    const own = (p) => { count.own++; if (state.missed.length < 60) state.missed.push(p.parts?.map((s) => s.head)); for (const s of p.parts ?? []) real.attachShader(p, settle(s)); if (p.varyings) real.transformFeedbackVaryings(p, ...p.varyings); real.linkProgram(p); };
    gl.linkProgram = (p) => {
      const [vertex, fragment] = [gl.VERTEX_SHADER, gl.FRAGMENT_SHADER].map((kind) => p.parts?.find((s) => s.kind === kind)?.look);
      if (vertex?.never && fragment?.never) { p.made = nothing(); p.keep = p.left = true; count.skipped++; return; }
      const same = waiting.get(key(vertex?.id, fragment?.id, p.varyings)), one = fragment?.scene ? same?.[0] : same?.shift(); // Only the scene's can be shared: for those the engine sets every value anew when it changes programs.
      if (!one) return own(p);
      p.made = make(one); p.keep = fragment.scene; count.taken++;
    };
    // Of each new program the engine's glue asks for every name in it, one by one. That's up to 2,400, and nearly all of them are in blocks, where
    // nobody looks for them by name. So it's told only of the others, and of a shared program that is worked out once.
    const names = (p) => { const q = p.made ?? p; if (q.names) return q.names; const n = real.getProgramParameter(q, gl.ACTIVE_UNIFORMS), every = [...Array(n).keys()];
      return (q.names = n ? every.filter(((block) => (i) => block[i] < 0)(gl.getActiveUniforms(q, every, gl.UNIFORM_BLOCK_INDEX))).map((i) => real.getActiveUniform(q, i)) : []); };
    gl.getActiveUniform = (p, i) => names(p)[i] ?? null;
    gl.getProgramParameter = (p, what) => {
      if (what === gl.ACTIVE_UNIFORMS) return names(p).length;
      const r = real.getProgramParameter(p.made ?? p, what);
      if (what !== gl.LINK_STATUS || !p.made) return r;
      if (r) { for (const s of p.parts) s.source = ""; return r; } // Nobody needs its text any more.
      delete p.made; own(p); return real.getProgramParameter(p, what); // Ours failed. If the engine's fails as well, it says why.
    };
    let using; gl.useProgram = (p) => { const q = p?.made ?? p; if (q !== using) real.useProgram(using = q); if (watching !== !!p?.left) watch(!watching); };
    // A shared one stays: the next material of its kind gets it back at once.
    gl.deleteProgram = (p) => { if (p?.made && !p.keep) real.deleteProgram(p.made); real.deleteProgram(p); };
    for (const name of ["getProgramInfoLog", "getUniformLocation", "getUniformBlockIndex", "uniformBlockBinding", "getActiveUniforms", "getActiveUniformBlockName",
      "getActiveUniformBlockParameter", "getUniformIndices", "getUniform", "getActiveAttrib", "getAttribLocation", "getFragDataLocation", "getTransformFeedbackVarying", "validateProgram"]) {
      const f = gl[name]; gl[name] = (p, ...rest) => f.call(gl, p?.made ?? p, ...rest);
    }

    // How many are still being built before the title. 0 in a browser that can't tell.
    state.left = () => { building = finished ? building.filter((p) => !ready(p)) : []; return finished ? queue.length + building.length : 0; };
    state.rest = (upto = 2) => { if (rushing) step(); return finished ? [...ahead, ...later].filter((o) => o.when <= upto).length : 0; }; // And after it. A round that waits asks in every frame, and that also starts them: a browser may slow the page's timers to one a second.
    state.built = () => (count.listed ? (finished ? count.listed - state.left() : Math.min(count.taken, count.listed)) / count.listed : 1);

    // From the title on, the rest is built: what only play shows, in the order it's needed there. Half of the processors get to do that, and the
    // other half goes on with the game. Any earlier, and the title would come seconds later. While the loading page is up, allow one pending program per logical processor.
    // Sending the whole queue at once can block the next synchronous WebGL query for over a second.
    const full = Math.max(1, navigator.hardwareConcurrency || 1), half = Math.max(1, full >> 1);
    let rushing = false;
    state.hurry = (now) => { rushing = now; };
    const step = () => {
      ahead = ahead.filter((o) => !ready(o.made));
      for (const end = performance.now() + 8; ;) { while (later[0]?.made) later.shift(); if (!later.length || ahead.length >= (rushing ? full : half)) return; const o = later.shift(); make(o); ahead.push(o); if (!rushing || performance.now() > end) return; }
    };
    const rest = () => { step(); if (later.length || ahead.length) setTimeout(rest, 10); };
    state.done = () => { if (state.warm) return; state.warm = performance.now(); if (finished) rest(); };
    if (state.warm && finished) rest(); // The list came after the title.
  }
})();
