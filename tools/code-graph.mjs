#!/usr/bin/env node
// Zero-dependency repo code-graph builder & token-saving lookup CLI.
// Usage:
//   node tools/code-graph.mjs build                 # rebuild docs/code-graph.json & docs/CODE_MAP.md
//   node tools/code-graph.mjs find <query>          # search symbols, constants, sections, DOM IDs
//   node tools/code-graph.mjs symbol <name>         # exact range, signature, section, callers, callees
//   node tools/code-graph.mjs callers <name>        # who calls <name> (with file:line)
//   node tools/code-graph.mjs callees <name>        # what <name> calls
//   node tools/code-graph.mjs section <query>       # list matching sections & symbols inside them
//   node tools/code-graph.mjs deps [file]           # module import / reverse-import graph
//   node tools/code-graph.mjs stats                 # quick repo overview

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(__filename), '..');
const GRAPH_PATH = path.join(ROOT, 'docs', 'code-graph.json');
const MAP_PATH = path.join(ROOT, 'docs', 'CODE_MAP.md');

const IGNORE_DIRS = new Set(['.git', 'node_modules', 'vendor', 'assets', 'docs']);
const CODE_EXTS = new Set(['.js', '.mjs', '.css', '.html']);

function walk(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name.startsWith('.') && ent.name !== '.gitignore') continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (IGNORE_DIRS.has(ent.name)) continue;
      walk(full, out);
    } else if (CODE_EXTS.has(path.extname(ent.name))) {
      out.push(full);
    }
  }
  return out;
}

function rel(p) {
  return path.relative(ROOT, p).split(path.sep).join('/');
}

// Strip comments and string literals on a single line while preserving length/tokens
// for brace counting and call detection. Handles multi-line block comments via state.
function stripCodeLine(line, state) {
  let out = '';
  let i = 0;
  const n = line.length;
  while (i < n) {
    if (state.inBlock) {
      const end = line.indexOf('*/', i);
      if (end === -1) return out;
      state.inBlock = false;
      i = end + 2;
      continue;
    }
    const ch = line[i];
    const next = line[i + 1];
    if (ch === '/' && next === '/') break;
    if (ch === '/' && next === '*') {
      state.inBlock = true;
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      const q = ch;
      i++;
      while (i < n) {
        if (line[i] === '\\') { i += 2; continue; }
        if (line[i] === q) { i++; break; }
        i++;
      }
      out += ' ';
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function resolveImport(fromFile, spec) {
  if (!spec.startsWith('.')) return spec;
  const base = path.dirname(path.join(ROOT, fromFile));
  const cand = path.resolve(base, spec);
  if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return rel(cand);
  for (const ext of ['.js', '.mjs']) {
    if (fs.existsSync(cand + ext)) return rel(cand + ext);
  }
  return rel(cand);
}

function parseJS(filePath, content) {
  const rpath = rel(filePath);
  const lines = content.split(/\r?\n/);
  const imports = [];
  const exports = [];
  const sections = [];
  const symbols = [];

  // Pre-pass: strip comments/strings per line for accurate brace-depth tracking
  const stripped = [];
  const st = { inBlock: false };
  for (let i = 0; i < lines.length; i++) {
    stripped.push(stripCodeLine(lines[i], st));
  }

  let depth = 0;
  const lineStartDepth = new Int32Array(lines.length);
  const lineEndDepth = new Int32Array(lines.length);
  for (let i = 0; i < lines.length; i++) {
    lineStartDepth[i] = depth;
    const s = stripped[i];
    for (let k = 0; k < s.length; k++) {
      if (s[k] === '{') depth++;
      else if (s[k] === '}') depth = Math.max(0, depth - 1);
    }
    lineEndDepth[i] = depth;
  }

  function findBlockEnd(startIdx) {
    const baseDepth = lineStartDepth[startIdx];
    let seenOpen = false;
    for (let j = startIdx; j < lines.length; j++) {
      if (stripped[j].includes('{')) seenOpen = true;
      if (seenOpen && lineEndDepth[j] <= baseDepth) return j + 1;
      if (!seenOpen && stripped[j].includes(';')) return j + 1;
    }
    return Math.min(lines.length, startIdx + 1);
  }

  // Extract imports (including multi-line imports)
  const importRe = /^\s*import\s+([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/gm;
  let im;
  while ((im = importRe.exec(content))) {
    const spec = im[2];
    const target = resolveImport(rpath, spec);
    const clause = im[1].replace(/\s+/g, ' ').trim();
    const names = [];
    const braceM = clause.match(/\{([^}]+)\}/);
    if (braceM) {
      for (const part of braceM[1].split(',')) {
        const t = part.trim();
        if (!t) continue;
        const asM = t.match(/^(\w+)\s+as\s+(\w+)$/);
        names.push(asM ? asM[2] : t);
      }
    }
    const nsM = clause.match(/\*\s+as\s+(\w+)/);
    if (nsM) names.push(`* as ${nsM[1]}`);
    const defM = clause.match(/^(\w+)(?:\s*,|$)/);
    if (defM && defM[1] !== 'type') names.push(defM[1]);
    imports.push({ from: target, spec, names });
  }

  // Scan top-level lines (depth === 0, or depth === 1 for IIFE/module wrappers)
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const d0 = lineStartDepth[i];
    const lineNo = i + 1;

    // Section banner comments: // ---- Name, // === Name, // Name ------
    if (d0 <= 1) {
      let secM = raw.match(/^\s*\/\/\s*[-=]{4,}\s*(.+?)\s*[-=]*\s*$/);
      if (!secM) secM = raw.match(/^\s*\/\/\s*([A-Za-z0-9][^\n]{2,60}?)\s*[-=]{4,}\s*$/);
      if (secM) {
        const title = secM[1].replace(/[-=]+$/g, '').trim();
        if (title.length >= 2 && title.length <= 72) {
          sections.push({ file: rpath, title, start: lineNo, end: lines.length });
        }
      }
    }

    if (d0 > 1) continue;
    const code = stripped[i];

    // Exported / top-level function declaration
    const fnM = raw.match(/^\s*(export\s+)?(default\s+)?(async\s+)?function\s+(\w+)\s*\(([^)]*)\)/);
    if (fnM) {
      const isExp = !!fnM[1];
      const name = fnM[4];
      const sig = `${fnM[3] ? 'async ' : ''}function ${name}(${fnM[5].trim()})`;
      const end = findBlockEnd(i);
      symbols.push({ name, kind: 'fn', file: rpath, start: lineNo, end, exported: isExp, sig });
      if (isExp) exports.push(name);
      continue;
    }

    // Exported / top-level class
    const clsM = raw.match(/^\s*(export\s+)?(default\s+)?class\s+(\w+)/);
    if (clsM) {
      const isExp = !!clsM[1];
      const name = clsM[3];
      const end = findBlockEnd(i);
      symbols.push({ name, kind: 'class', file: rpath, start: lineNo, end, exported: isExp, sig: `class ${name}` });
      if (isExp) exports.push(name);
      continue;
    }

    // Arrow / function expression assigned to const/let
    const arrowM = raw.match(/^\s*(export\s+)?(const|let)\s+(\w+)\s*=\s*(async\s+)?(\([^)]*\)|[A-Za-z_$]\w*)\s*=>/);
    if (arrowM) {
      const isExp = !!arrowM[1];
      const name = arrowM[3];
      const end = findBlockEnd(i);
      const sig = `${arrowM[2]} ${name} = ${arrowM[4] ? 'async ' : ''}${arrowM[5]} =>`;
      symbols.push({ name, kind: 'fn', file: rpath, start: lineNo, end, exported: isExp, sig });
      if (isExp) exports.push(name);
      continue;
    }

    // Exported const/let/var or UPPER_CASE tuning constants (at depth 0 only)
    if (d0 === 0) {
      const expVarM = raw.match(/^\s*export\s+(const|let|var)\s+(\w+)\s*=/);
      if (expVarM) {
        const name = expVarM[2];
        const end = findBlockEnd(i);
        symbols.push({ name, kind: 'const', file: rpath, start: lineNo, end, exported: true, sig: raw.trim().slice(0, 90) });
        exports.push(name);
        continue;
      }
      const constM = raw.match(/^\s*const\s+([A-Z][A-Z0-9_]{2,})\s*=\s*([^;]+)/);
      if (constM) {
        const name = constM[1];
        const val = constM[2].replace(/\/\/.*$/, '').trim().slice(0, 52);
        symbols.push({ name, kind: 'const', file: rpath, start: lineNo, end: lineNo, exported: false, sig: `const ${name} = ${val}` });
        continue;
      }
      // Named re-exports: export { a, b }
      const reExpM = code.match(/^\s*export\s*\{([^}]+)\}/);
      if (reExpM) {
        for (const p of reExpM[1].split(',')) {
          const t = p.trim();
          if (!t) continue;
          const asM = t.match(/(\w+)\s+as\s+(\w+)/);
          exports.push(asM ? asM[2] : t);
        }
      }
    }
  }

  // Finalize section end lines
  for (let s = 0; s < sections.length; s++) {
    sections[s].end = s + 1 < sections.length ? sections[s + 1].start - 1 : lines.length;
  }

  return {
    path: rpath,
    ext: path.extname(filePath),
    lines: lines.length,
    bytes: Buffer.byteLength(content, 'utf8'),
    imports,
    exports: [...new Set(exports)],
    sections,
    symbols,
    _stripped: stripped,
  };
}

function parseCSS(filePath, content) {
  const rpath = rel(filePath);
  const lines = content.split(/\r?\n/);
  const symbols = [];
  const sections = [];
  const seen = new Set();
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const lineNo = i + 1;
    const cm = raw.match(/^\s*\/\*\s*([^*]{4,68}?)\s*\*\/\s*$/);
    if (cm) sections.push({ file: rpath, title: cm[1].trim(), start: lineNo, end: lines.length });
    const idRe = /#([A-Za-z_][\w-]*)/g;
    let m;
    while ((m = idRe.exec(raw))) {
      const id = '#' + m[1];
      if (!seen.has(id)) {
        seen.add(id);
        symbols.push({ name: id, kind: 'css-id', file: rpath, start: lineNo, end: lineNo, exported: false, sig: raw.trim().slice(0, 80) });
      }
    }
  }
  for (let s = 0; s < sections.length; s++) {
    sections[s].end = s + 1 < sections.length ? sections[s + 1].start - 1 : lines.length;
  }
  return { path: rpath, ext: '.css', lines: lines.length, bytes: Buffer.byteLength(content, 'utf8'), imports: [], exports: [], sections, symbols };
}

function parseHTML(filePath, content) {
  const rpath = rel(filePath);
  const lines = content.split(/\r?\n/);
  const imports = [];
  const symbols = [];
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const lineNo = i + 1;
    const scRe = /(?:src|href)=['"]([^'"]+\.(?:js|mjs|css))['"]/g;
    let m;
    while ((m = scRe.exec(raw))) {
      const spec = m[1].split('?')[0];
      if (!spec.startsWith('http')) {
        imports.push({ from: resolveImport(rpath, spec.startsWith('.') ? spec : './' + spec), spec, names: [] });
      }
    }
    const idRe = /\bid=['"]([^'"]+)['"]/g;
    while ((m = idRe.exec(raw))) {
      symbols.push({ name: '#' + m[1], kind: 'dom-id', file: rpath, start: lineNo, end: lineNo, exported: false, sig: raw.trim().slice(0, 80) });
    }
  }
  return { path: rpath, ext: '.html', lines: lines.length, bytes: Buffer.byteLength(content, 'utf8'), imports, exports: [], sections: [], symbols };
}

function buildGraph() {
  const t0 = Date.now();
  const absFiles = walk(ROOT).sort();
  const parsed = [];

  for (const fp of absFiles) {
    const ext = path.extname(fp);
    const content = fs.readFileSync(fp, 'utf8');
    if (ext === '.js' || ext === '.mjs') parsed.push(parseJS(fp, content));
    else if (ext === '.css') parsed.push(parseCSS(fp, content));
    else if (ext === '.html') parsed.push(parseHTML(fp, content));
  }

  // Index callable symbol names (functions & classes)
  const fnByName = new Map();
  for (const f of parsed) {
    for (const sym of f.symbols) {
      if (sym.kind === 'fn' || sym.kind === 'class') {
        if (!fnByName.has(sym.name)) fnByName.set(sym.name, []);
        fnByName.get(sym.name).push(sym);
      }
    }
  }

  // Build call-graph edges: for every function symbol, find calls to known repo functions
  const callRe = /\b([A-Za-z_$]\w*)\s*\(/g;
  const callees = {}; // key: "file::name" -> [{ name, file, line }]
  const callers = {}; // key: "name" -> [{ caller, file, line }]

  for (const f of parsed) {
    if (!f._stripped) continue;
    // Map each line to its enclosing function symbol
    const lineOwner = new Array(f._stripped.length).fill(null);
    for (const sym of f.symbols) {
      if (sym.kind !== 'fn' && sym.kind !== 'class') continue;
      for (let ln = sym.start - 1; ln < Math.min(sym.end, lineOwner.length); ln++) {
        lineOwner[ln] = sym;
      }
    }
    const localNames = new Set(f.symbols.map((s) => s.name));
    const importedNames = new Set();
    for (const imp of f.imports) for (const n of imp.names) importedNames.add(n);

    for (let i = 0; i < f._stripped.length; i++) {
      const owner = lineOwner[i];
      const s = f._stripped[i];
      if (!s || !s.includes('(')) continue;
      callRe.lastIndex = 0;
      let m;
      while ((m = callRe.exec(s))) {
        const callee = m[1];
        if (!fnByName.has(callee)) continue;
        if (owner && callee === owner.name && i + 1 === owner.start) continue; // skip own declaration
        // Ignore method calls like obj.foo( unless foo is imported/local and not preceded by '.'
        const prevCh = m.index > 0 ? s[m.index - 1] : '';
        if (prevCh === '.') continue;
        if (!localNames.has(callee) && !importedNames.has(callee)) continue;

        const callerName = owner ? owner.name : '<top-level>';
        if (owner) {
          const ck = `${f.path}::${owner.name}`;
          if (!callees[ck]) callees[ck] = [];
          if (!callees[ck].includes(callee)) callees[ck].push(callee);
        }
        if (!callers[callee]) callers[callee] = [];
        const callSite = `${f.path}:${i + 1}`;
        // Dedupe same caller+line
        if (!callers[callee].some((c) => c.site === callSite)) {
          callers[callee].push({ caller: callerName, site: callSite });
        }
      }
    }
    delete f._stripped;
  }

  // Build file dependency edges
  const fileSet = new Set(parsed.map((f) => f.path));
  const edges = [];
  for (const f of parsed) {
    for (const imp of f.imports) {
      if (fileSet.has(imp.from)) {
        edges.push({ from: f.path, to: imp.from, names: imp.names });
      }
    }
  }

  const graph = {
    meta: {
      generatedAt: new Date().toISOString(),
      buildMs: Date.now() - t0,
      fileCount: parsed.length,
      totalLines: parsed.reduce((a, f) => a + f.lines, 0),
      symbolCount: parsed.reduce((a, f) => a + f.symbols.length, 0),
      sectionCount: parsed.reduce((a, f) => a + f.sections.length, 0),
    },
    files: parsed,
    edges,
    callees,
    callers,
  };

  fs.mkdirSync(path.dirname(GRAPH_PATH), { recursive: true });
  fs.writeFileSync(GRAPH_PATH, JSON.stringify(graph, null, 2));
  fs.writeFileSync(MAP_PATH, renderCodeMap(graph));
  return graph;
}

function renderCodeMap(graph) {
  const out = [];
  out.push('# ZPF Repository Code Map');
  out.push('');
  out.push(`> Auto-generated by \`node tools/code-graph.mjs build\` (${graph.meta.fileCount} files · ${graph.meta.totalLines.toLocaleString()} lines · ${graph.meta.symbolCount} symbols · ${graph.meta.sectionCount} sections).`);
  out.push('> Use `node tools/code-graph.mjs find|symbol|section|callers|deps` to jump straight to exact line ranges instead of scanning full files.');
  out.push('');
  out.push('## Quick Lookup Commands');
  out.push('```bash');
  out.push('node tools/code-graph.mjs find <term>       # fuzzy search functions, constants, sections, DOM IDs');
  out.push('node tools/code-graph.mjs symbol <name>     # exact file:start-end, signature, callers & callees');
  out.push('node tools/code-graph.mjs section <term>    # list matching sections & symbols inside them');
  out.push('node tools/code-graph.mjs callers <name>    # every call site (file:line) for <name>');
  out.push('node tools/code-graph.mjs deps [file]       # module imports & reverse importers');
  out.push('node tools/code-graph.mjs build             # refresh docs/code-graph.json & docs/CODE_MAP.md');
  out.push('```');
  out.push('');
  out.push('## Module Dependency Graph');
  out.push('```mermaid');
  out.push('flowchart LR');
  const idMap = new Map();
  let seq = 0;
  const nodeId = (p) => {
    if (!idMap.has(p)) idMap.set(p, `F${seq++}`);
    return idMap.get(p);
  };
  const jsEdges = graph.edges.filter((e) => e.from.endsWith('.js') || e.from.endsWith('.html'));
  const shown = new Set();
  for (const e of jsEdges) {
    if (e.from.startsWith('tools/') || e.to.endsWith('.css')) continue;
    const key = `${e.from}->${e.to}`;
    if (shown.has(key)) continue;
    shown.add(key);
    out.push(`  ${nodeId(e.from)}["${e.from}"] --> ${nodeId(e.to)}["${e.to}"]`);
  }
  out.push('```');
  out.push('');
  out.push('## Files Overview');
  out.push('| File | Lines | Symbols | Key Exports |');
  out.push('|---|---:|---:|---|');
  for (const f of graph.files) {
    const expStr = f.exports.length ? f.exports.slice(0, 8).join(', ') + (f.exports.length > 8 ? ` (+${f.exports.length - 8})` : '') : '—';
    out.push(`| \`${f.path}\` | ${f.lines} | ${f.symbols.length} | ${expStr} |`);
  }
  out.push('');
  out.push('## Major File Sections (Exact Line Ranges)');
  for (const f of graph.files) {
    if (!f.sections.length) continue;
    out.push('');
    out.push(`### \`${f.path}\` (${f.lines} lines)`);
    for (const s of f.sections) {
      const fns = f.symbols
        .filter((sym) => sym.kind === 'fn' && sym.start >= s.start && sym.start <= s.end)
        .map((sym) => sym.name);
      const preview = fns.length
        ? ' — `' + fns.slice(0, 6).join('`, `') + (fns.length > 6 ? `, +${fns.length - 6}` : '') + '`'
        : '';
      out.push(`- **L${s.start}–L${s.end}** \`${s.title}\`${preview}`);
    }
  }
  out.push('');
  return out.join('\n');
}

function loadGraphFresh() {
  let stale = !fs.existsSync(GRAPH_PATH);
  if (!stale) {
    const gMtime = fs.statSync(GRAPH_PATH).mtimeMs;
    for (const fp of walk(ROOT)) {
      if (fs.statSync(fp).mtimeMs > gMtime) { stale = true; break; }
    }
  }
  if (stale) return buildGraph();
  return JSON.parse(fs.readFileSync(GRAPH_PATH, 'utf8'));
}

function cmdFind(graph, query) {
  if (!query) { console.error('Usage: find <query>'); process.exit(1); }
  const q = query.toLowerCase();
  const hits = [];

  for (const f of graph.files) {
    for (const s of f.sections) {
      if (s.title.toLowerCase().includes(q)) {
        hits.push({ score: s.title.toLowerCase() === q ? 0 : 1, line: `${f.path}:${s.start}-${s.end}  [section]  ${s.title}` });
      }
    }
    for (const sym of f.symbols) {
      const nl = sym.name.toLowerCase();
      if (nl.includes(q) || sym.sig.toLowerCase().includes(q)) {
        const callersN = (graph.callers[sym.name] || []).length;
        const cTag = sym.kind === 'fn' ? `  (${callersN} callers)` : '';
        const sc = nl === q ? 0 : nl.startsWith(q) ? 1 : nl.includes(q) ? 2 : 3;
        hits.push({ score: sc, line: `${f.path}:${sym.start}-${sym.end}  [${sym.kind}]  ${sym.sig}${cTag}` });
      }
    }
  }
  hits.sort((a, b) => a.score - b.score || a.line.localeCompare(b.line));
  if (!hits.length) {
    console.log(`No matches for "${query}".`);
    return;
  }
  for (const h of hits.slice(0, 45)) console.log(h.line);
  if (hits.length > 45) console.log(`... +${hits.length - 45} more matches (narrow your query)`);
}

function cmdSymbol(graph, name) {
  if (!name) { console.error('Usage: symbol <name>'); process.exit(1); }
  const ql = name.toLowerCase();
  const defs = [];
  for (const f of graph.files) {
    for (const sym of f.symbols) {
      if (sym.name.toLowerCase() === ql) defs.push({ f, sym });
    }
  }
  if (!defs.length) {
    console.log(`Exact symbol "${name}" not found. Fuzzy matches:`);
    return cmdFind(graph, name);
  }
  for (const { f, sym } of defs) {
    const sec = f.sections.find((s) => sym.start >= s.start && sym.start <= s.end);
    console.log(`${sym.file}:${sym.start}-${sym.end}  [${sym.kind}${sym.exported ? ' export' : ''}]`);
    console.log(`  sig:     ${sym.sig}`);
    if (sec) console.log(`  section: ${sec.title} (L${sec.start}-L${sec.end})`);
    const ck = `${sym.file}::${sym.name}`;
    const outs = graph.callees[ck] || [];
    console.log(`  callees (${outs.length}): ${outs.length ? outs.join(', ') : 'none'}`);
    const ins = graph.callers[sym.name] || [];
    console.log(`  callers (${ins.length}):`);
    for (const c of ins.slice(0, 25)) console.log(`    - ${c.site}  (${c.caller})`);
    if (ins.length > 25) console.log(`    ... +${ins.length - 25} more`);
  }
}

function cmdCallers(graph, name) {
  if (!name) { console.error('Usage: callers <name>'); process.exit(1); }
  const ins = graph.callers[name] || [];
  if (!ins.length) { console.log(`No callers found for "${name}".`); return; }
  console.log(`Callers of ${name} (${ins.length}):`);
  for (const c of ins) console.log(`  ${c.site}  in ${c.caller}`);
}

function cmdCallees(graph, name) {
  if (!name) { console.error('Usage: callees <name>'); process.exit(1); }
  const keys = Object.keys(graph.callees).filter((k) => k.endsWith(`::${name}`));
  if (!keys.length) { console.log(`No callees found for "${name}".`); return; }
  for (const k of keys) {
    console.log(`${k} calls (${graph.callees[k].length}):`);
    for (const c of graph.callees[k]) console.log(`  - ${c}`);
  }
}

function cmdSection(graph, query) {
  const q = (query || '').toLowerCase();
  let count = 0;
  for (const f of graph.files) {
    for (const s of f.sections) {
      if (q && !s.title.toLowerCase().includes(q) && !f.path.toLowerCase().includes(q)) continue;
      count++;
      console.log(`${f.path}:${s.start}-${s.end}  ${s.title}`);
      const syms = f.symbols.filter((sym) => sym.start >= s.start && sym.start <= s.end && (sym.kind === 'fn' || sym.kind === 'class'));
      if (syms.length) {
        console.log('  ' + syms.map((x) => `${x.name}:${x.start}`).join(', '));
      }
    }
  }
  if (!count) console.log(`No sections matching "${query}".`);
}

function cmdDeps(graph, target) {
  if (!target) {
    for (const f of graph.files) {
      const outs = graph.edges.filter((e) => e.from === f.path).map((e) => e.to);
      if (outs.length) console.log(`${f.path} -> ${outs.join(', ')}`);
    }
    return;
  }
  const tl = target.toLowerCase();
  const matches = graph.files.filter((f) => f.path.toLowerCase().includes(tl));
  if (!matches.length) { console.log(`No file matching "${target}".`); return; }
  for (const f of matches) {
    const outs = graph.edges.filter((e) => e.from === f.path);
    const ins = graph.edges.filter((e) => e.to === f.path);
    console.log(`${f.path} (${f.lines} lines, ${f.symbols.length} symbols)`);
    console.log(`  imports (${outs.length}):`);
    for (const e of outs) console.log(`    -> ${e.to}${e.names.length ? ` [${e.names.join(', ')}]` : ''}`);
    console.log(`  imported by (${ins.length}):`);
    for (const e of ins) console.log(`    <- ${e.from}${e.names.length ? ` [${e.names.join(', ')}]` : ''}`);
  }
}

const [cmd = 'stats', ...rest] = process.argv.slice(2);
const arg = rest.join(' ').trim();

if (cmd === 'build') {
  const g = buildGraph();
  console.log(`Built code graph in ${g.meta.buildMs} ms: ${g.meta.fileCount} files, ${g.meta.totalLines} lines, ${g.meta.symbolCount} symbols, ${g.meta.sectionCount} sections.`);
  console.log(`  JSON: ${rel(GRAPH_PATH)}`);
  console.log(`  Map:  ${rel(MAP_PATH)}`);
} else {
  const g = loadGraphFresh();
  if (cmd === 'find') cmdFind(g, arg);
  else if (cmd === 'symbol') cmdSymbol(g, arg);
  else if (cmd === 'callers') cmdCallers(g, arg);
  else if (cmd === 'callees') cmdCallees(g, arg);
  else if (cmd === 'section') cmdSection(g, arg);
  else if (cmd === 'deps') cmdDeps(g, arg);
  else if (cmd === 'stats') {
    console.log(`Files: ${g.meta.fileCount} | Lines: ${g.meta.totalLines} | Symbols: ${g.meta.symbolCount} | Sections: ${g.meta.sectionCount} | Edges: ${g.edges.length}`);
  } else {
    console.error(`Unknown command "${cmd}". Use: build | find | symbol | callers | callees | section | deps | stats`);
    process.exit(1);
  }
}
