// Goes into the page of a web build, ahead of the engine. tools/web_programs.mjs puts it there, together with the list it reads.
// The engine builds its shader programs one after another and waits for each. On Windows that takes over a minute. A browser can build many
// at the same time, so this asks for all of them as soon as the page opens, while the game is still loading. When the engine wants a
// program, it gets the one that is already there. A program that isn't in the list is built the engine's own way, so a list that is
// out of date costs time and nothing else.
(() => {
  "use strict";
  const count = { listed: 0, taken: 0, own: 0, skipped: 0 }; // own: built the engine's way. skipped: never drawn with, so never built.
  // The game asks how many are still being built, and says when it has drawn everything once. built() is the share that is there, for the page's line.
  const state = window.programs = { count, warm: 0, left: () => 0, built: () => 0, done() { state.warm = performance.now(); } };
  const list = fetch("index.programs.json").then((r) => r.json());
  // The browser needs a moment for the graphics card, and the page stands still meanwhile. So it is drawn first.
  const page = new Promise((ok) => { const f = () => { requestAnimationFrame(() => setTimeout(ok)); setTimeout(ok, 500); }; document.readyState === "loading" ? addEventListener("DOMContentLoaded", f) : f(); });
  // Without a list or without WebGL 2 this does nothing, and the engine says itself what is wrong.
  Promise.all([list, page]).then(([l]) => { const gl = document.getElementById("canvas").getContext("webgl2", l.context); if (gl) start(gl, l); }).catch(() => {});

  function start(gl, { lines, sources, programs }) {
    // Each source is pieces of one long list of lines: where a piece begins and how many lines it has. All of them written out are tens of
    // megabytes, so only a number made from each is kept, to know it by.
    // The engine writes two things differently from one browser to the next, and so must this.
    const vertices = new Set(programs.map((p) => p[0])), views = gl.getSupportedExtensions().some((e) => e.includes("multiview")), small = gl.getParameter(gl.MAX_UNIFORM_BLOCK_SIZE) < 65536;
    const VIEWS = "#if defined(GL_OVR_multiview2)\n#extension GL_OVR_multiview2 : require\n#elif defined(GL_OVR_multiview)\n#extension GL_OVR_multiview : require\n#endif\n";
    const text = (i) => {
      const all = [], pieces = sources[i]; for (let n = 0; n < pieces.length; n += 2) for (let k = 0; k < pieces[n + 1]; k++) all.push(lines[pieces[n] + k]);
      let t = all.join("\n"); if (views) t = t.replace("#define EMULATE_MULTIVIEW\n", `${VIEWS}${vertices.has(i) ? "layout(num_views=2) in;\n" : ""}#define ViewIndex gl_ViewID_OVR\n`);
      return small ? t.replace("#define MAX_LIGHTS 256\n", "#define MAX_LIGHTS 64\n") : t;
    };
    const { imul } = Math, sum = (t) => { let a = 5381, b = 52711; for (let i = 0; i < t.length; i++) { const c = t.charCodeAt(i); a = imul(a, 33) ^ c; b = imul(b, 31) ^ c; } return (a >>> 0) * 1048576 + (b & 1048575); };
    const numbers = new Map(), find = (t) => { const i = numbers.get(sum(t)); return i !== undefined && text(i) === t ? i : -1; };
    const real = {}; for (const name of ["createProgram", "createShader", "shaderSource", "compileShader", "getShaderParameter", "getShaderInfoLog", "attachShader", "deleteShader",
      "transformFeedbackVaryings", "linkProgram", "getProgramParameter", "useProgram", "deleteProgram"]) real[name] = gl[name].bind(gl);
    const finished = gl.getExtension("KHR_parallel_shader_compile")?.COMPLETION_STATUS_KHR;

    const build = (vertex, fragment, varyings) => {
      const p = real.createProgram();
      for (const [kind, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
        const s = real.createShader(kind); real.shaderSource(s, source); real.compileShader(s); real.attachShader(p, s); real.deleteShader(s); // It goes when the program does.
      }
      if (varyings) real.transformFeedbackVaryings(p, ...varyings);
      real.linkProgram(p); return p;
    };
    const key = (vertex, fragment, varyings) => `${vertex} ${fragment} ${varyings ? JSON.stringify(varyings) : ""}`;
    const waiting = new Map(), queue = []; let building = [];
    for (const [vertex, fragment, skip, varyings] of programs) {
      const one = { vertex, fragment, varyings, skip, made: null }, k = key(vertex, fragment, varyings);
      (waiting.get(k) ?? waiting.set(k, []).get(k)).push(one); if (!skip) queue.push(one);
    }
    count.listed = programs.length; const all = queue.length;
    const make = (one) => { if (!one.made) building.push(one.made = build(text(one.vertex), text(one.fragment), one.varyings)); return one.made; };
    // A few at a time, so the page can still draw its progress bar. The engine needs seconds to load, so the numbers are there in time.
    let known = 0; const more = () => {
      for (const end = performance.now() + 8; performance.now() < end;) if (queue.length) make(queue.shift()); else if (known < sources.length) numbers.set(sum(text(known)), known++); else return;
      setTimeout(more);
    };
    more();

    // What the engine gets for a program that is never drawn with. It only asks where the uniforms are, and there are none.
    let empty; const nothing = () => (empty ??= build("#version 300 es\nvoid main() { gl_Position = vec4(0.0); }", "#version 300 es\nprecision mediump float; out vec4 c; void main() { c = vec4(0.0); }"));

    // The engine also takes one of those up at its start without drawing. Only a draw would show that it was wrongly left out.
    const draws = ["drawArrays", "drawElements", "drawArraysInstanced", "drawElementsInstanced", "drawRangeElements"]; let watching = false, told = false;
    const watch = (on) => { watching = on; for (const name of draws) if (on) { const f = gl[name].bind(gl); gl[name] = (...a) => { if (!told) console.error("ERROR: web_programs.js left out a program that is drawn with after all"); told = true; f(...a); }; } else delete gl[name]; };

    // From here on the engine's own calls. A source we know isn't compiled until it turns out that nobody made its program.
    const settle = (s) => { if (s.source !== undefined) { real.shaderSource(s, s.source); real.compileShader(s); s.source = undefined; } return s; };
    gl.createShader = (kind) => { const s = real.createShader(kind); if (s) s.kind = kind; return s; };
    gl.shaderSource = (s, source) => { while (known < sources.length) numbers.set(sum(text(known)), known++); s.id = find(source); if (s.id < 0) real.shaderSource(s, source); else s.source = source; };
    gl.compileShader = (s) => { if (s.source === undefined) real.compileShader(s); };
    gl.getShaderParameter = (s, what) => (s.source !== undefined && what === gl.COMPILE_STATUS ? true : real.getShaderParameter(settle(s), what));
    gl.getShaderInfoLog = (s) => real.getShaderInfoLog(settle(s));
    gl.attachShader = (p, s) => { (p.parts ??= []).push(s); };
    gl.transformFeedbackVaryings = (p, names, mode) => { p.varyings = [names, mode]; };
    const own = (p) => { count.own++; for (const s of p.parts ?? []) real.attachShader(p, settle(s)); if (p.varyings) real.transformFeedbackVaryings(p, ...p.varyings); real.linkProgram(p); };
    gl.linkProgram = (p) => {
      const part = (kind) => p.parts?.find((s) => s.kind === kind)?.id, one = waiting.get(key(part(gl.VERTEX_SHADER), part(gl.FRAGMENT_SHADER), p.varyings))?.shift();
      if (!one) return own(p);
      p.left = one.skip === 1; if (p.left) { p.made = nothing(); count.skipped++; } else { p.made = make(one); count.taken++; }
    };
    gl.getProgramParameter = (p, what) => {
      const r = real.getProgramParameter(p.made ?? p, what);
      if (what !== gl.LINK_STATUS || !p.made) return r;
      if (r) { for (const s of p.parts) s.source = ""; return r; } // Nobody needs its text any more.
      delete p.made; own(p); return real.getProgramParameter(p, what); // Ours failed. If the engine's fails as well, it says why.
    };
    gl.useProgram = (p) => { real.useProgram(p?.made ?? p); if (watching !== !!p?.left) watch(!watching); };
    gl.deleteProgram = (p) => { if (p?.made && p.made !== empty) real.deleteProgram(p.made); real.deleteProgram(p); };
    for (const name of ["getProgramInfoLog", "getUniformLocation", "getUniformBlockIndex", "uniformBlockBinding", "getActiveUniform", "getActiveUniforms", "getActiveUniformBlockName",
      "getActiveUniformBlockParameter", "getUniformIndices", "getUniform", "getActiveAttrib", "getAttribLocation", "getFragDataLocation", "getTransformFeedbackVarying", "validateProgram"]) {
      const f = gl[name]; gl[name] = (p, ...rest) => f.call(gl, p?.made ?? p, ...rest);
    }

    // How many are still being built. 0 in a browser that can't tell.
    state.left = () => { building = finished ? building.filter((p) => !real.getProgramParameter(p, finished)) : []; return finished ? queue.length + building.length : 0; };
    state.built = () => (all ? (finished ? all - state.left() : count.taken) / all : 1);
  }
})();
