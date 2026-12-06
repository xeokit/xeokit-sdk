// Semantic comparison of the hand-written declarations (types/) with the
// declarations that tsc generates from the JSDoc comments (gen-types/).
//
// Usage (from the repository root, after "npm --prefix scripts/declarations run generate"):
//   node scripts/declarations/compare.mjs [--json out.json] [--verbose] [--check]
//
// accepted.json lists the differences that stay, each with the reason. The report counts them
// apart from the open items. --check exits with 1 while a missing type is open.
//
// The script reports what types/ declares and gen-types/ does not:
//   - unresolved refs   type names in gen-types/ that do not resolve (the user gets "any")
//   - lib-shadowed refs type names that resolve to a DOM type, although the SDK declares that name
//   - root exports      names that "@xeokit/xeokit-sdk" exports in types/ only
//   - declarations      top-level classes, interfaces, types, functions, constants
//   - members           members of matched classes, interfaces, object types and constants
//   - hidden members    members that gen-types/ has, but as private or protected
//   - events            for each event that types/ declares in an on() overload, the type of the
//                       value that the callback gets, in both trees (any in gen-types/ = missing)
//   - heritage          base classes that differ
//   - any in gen        members that types/ types and gen-types/ types as "any"
// It also counts members whose types differ ("different"). Those are not listed
// unless --verbose is given.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ts = require("typescript");

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../..");
const args = process.argv.slice(2);
const jsonOut = args.includes("--json") ? args[args.indexOf("--json") + 1] : null;
const verbose = args.includes("--verbose");
// --gen-dir <dir> compares a tree in another folder, for example one generated from a combination of branches.
const genDirArg = args.includes("--gen-dir") ? path.resolve(args[args.indexOf("--gen-dir") + 1]) : null;

function listDts(dir) {
    const out = [];
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) out.push(...listDts(p));
        else if (e.name.endsWith(".d.ts")) out.push(p);
    }
    return out;
}

const options = {
    noEmit: true,
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    skipLibCheck: true,
    strict: false,
    types: [],
    lib: ["lib.esnext.d.ts", "lib.dom.d.ts"],
};

function loadTree(name) {
    const root = name === "gen-types" && genDirArg ? genDirArg : path.join(repo, name);
    const files = listDts(root);
    const program = ts.createProgram(files, options);
    const checker = program.getTypeChecker();
    const decls = new Map(); // name -> [{ name, kind, file, symbol, node }]
    for (const sf of program.getSourceFiles()) {
        if (!sf.fileName.startsWith(root + path.sep) && !sf.fileName.startsWith(root + "/")) continue;
        const rel = path.relative(root, sf.fileName);
        for (const st of sf.statements) {
            for (const d of namedDecls(st)) {
                const sym = checker.getSymbolAtLocation(d.nameNode);
                if (!sym) continue;
                const entry = { name: d.name, kind: d.kind, file: rel, symbol: sym, node: d.node, exported: d.exported };
                if (!decls.has(d.name)) decls.set(d.name, []);
                decls.get(d.name).push(entry);
            }
        }
    }
    const indexSf = program.getSourceFile(path.join(root, "index.d.ts"));
    const indexSym = checker.getSymbolAtLocation(indexSf);
    const rootExports = new Map();
    for (const s of checker.getExportsOfModule(indexSym)) {
        const target = s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s;
        rootExports.set(s.getName(), target);
    }
    return { name, root, program, checker, decls, rootExports };
}

function hasExport(node) {
    return !!(ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Export);
}

function namedDecls(st) {
    const out = [];
    const add = (nameNode, kind, node) => out.push({ name: nameNode.text, nameNode, kind, node, exported: hasExport(node) });
    if (ts.isClassDeclaration(st) && st.name) add(st.name, "class", st);
    else if (ts.isInterfaceDeclaration(st)) add(st.name, "interface", st);
    else if (ts.isTypeAliasDeclaration(st)) add(st.name, "type", st);
    else if (ts.isFunctionDeclaration(st) && st.name) add(st.name, "function", st);
    else if (ts.isEnumDeclaration(st)) add(st.name, "enum", st);
    else if (ts.isModuleDeclaration(st) && ts.isIdentifier(st.name)) add(st.name, "namespace", st);
    else if (ts.isVariableStatement(st)) {
        for (const d of st.declarationList.declarations) {
            if (ts.isIdentifier(d.name)) out.push({ name: d.name.text, nameNode: d.name, kind: "const", node: d, exported: hasExport(st) });
        }
    }
    return out;
}

// Pick the generated declaration whose path is closest to the hand-written one.
function bestMatch(entry, candidates) {
    if (candidates.length === 1) return candidates[0];
    const score = (c) => {
        const a = entry.file.toLowerCase().split(path.sep);
        const b = c.file.toLowerCase().split(path.sep);
        let s = 0;
        for (const part of a) if (b.includes(part)) s++;
        if (c.kind === entry.kind) s += 10;
        return s;
    };
    return [...candidates].sort((x, y) => score(y) - score(x))[0];
}

function memberAccess(sym) {
    const d = sym.valueDeclaration || (sym.declarations && sym.declarations[0]);
    if (!d) return "public";
    const f = ts.getCombinedModifierFlags(d);
    if (f & ts.ModifierFlags.Private) return "private";
    if (f & ts.ModifierFlags.Protected) return "protected";
    if (d.name && ts.isPrivateIdentifier(d.name)) return "private";
    return "public";
}

function memberKind(sym) {
    if (sym.flags & ts.SymbolFlags.Method) return "method";
    if (sym.flags & ts.SymbolFlags.GetAccessor || sym.flags & ts.SymbolFlags.SetAccessor) return "accessor";
    return "property";
}

function declaringOwner(sym) {
    const d = sym.valueDeclaration || (sym.declarations && sym.declarations[0]);
    let p = d && d.parent;
    while (p) {
        if ((ts.isClassDeclaration(p) || ts.isInterfaceDeclaration(p)) && p.name) return p.name.text;
        if (ts.isTypeAliasDeclaration(p)) return p.name.text;
        if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) return p.name.text;
        p = p.parent;
    }
    return undefined;
}

function sideTypes(tree, entry) {
    const { checker } = tree;
    const sym = entry.symbol;
    const res = {};
    if (entry.kind === "class" || entry.kind === "interface" || entry.kind === "type") {
        res.instance = checker.getDeclaredTypeOfSymbol(sym);
    }
    if (entry.kind === "class" || entry.kind === "const" || entry.kind === "namespace" || entry.kind === "function") {
        res.static = checker.getTypeOfSymbolAtLocation(sym, entry.node);
    }
    return res;
}

function propsOf(tree, type, location) {
    const { checker } = tree;
    const map = new Map();
    if (!type) return map;
    let t = type;
    // For unions and intersections, compare the apparent properties.
    for (const p of checker.getPropertiesOfType(checker.getApparentType(t))) {
        const name = p.getName();
        if (name === "prototype" || name.startsWith("__@") || name.startsWith("#")) continue;
        const pt = checker.getTypeOfSymbolAtLocation(p, location);
        map.set(name, {
            name,
            symbol: p,
            access: memberAccess(p),
            kind: memberKind(p),
            optional: !!(p.flags & ts.SymbolFlags.Optional),
            owner: declaringOwner(p),
            signatures: checker.getSignaturesOfType(pt, ts.SignatureKind.Call).length,
            type: checker.typeToString(pt, undefined, ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseFullyQualifiedType),
        });
    }
    return map;
}

function baseNames(tree, entry) {
    if (entry.kind !== "class" && entry.kind !== "interface") return [];
    const out = [];
    for (const h of entry.node.heritageClauses || []) {
        for (const t of h.types) out.push(t.expression.getText());
    }
    return out;
}

function normType(s) {
    return s
        .replace(/import\("[^"]*"\)\./g, "")
        .replace(/\bNumber\b/g, "number").replace(/\bString\b/g, "string").replace(/\bBoolean\b/g, "boolean")
        .replace(/\[\w+: (string|number)\]/g, "[key: $1]")
        .replace(/\((\w+ \| [\w ]+)\)/g, "$1")
        .replace(/\s+/g, " ")
        .trim();
}

// Type references in a tree that do not resolve (the user gets "any"), and references
// that resolve to a DOM or ES library type although the tree declares a class with
// that name (for example {Node} without an import resolves to the DOM Node).
// References that are meant to be DOM types.
const expectedLibRefs = new Set([
    "extras/ContextMenu/ContextMenu.d.ts:Node", // parentNode is a DOM Node, for example a ShadowRoot
]);

function referenceProblems(tree) {
    const { program, checker, root, decls } = tree;
    const unresolved = [];
    const libShadowed = [];
    for (const sf of program.getSourceFiles()) {
        if (!sf.fileName.startsWith(root + "/")) continue;
        const rel = path.relative(root, sf.fileName);
        const visit = (n) => {
            let nameNode;
            if (ts.isTypeReferenceNode(n)) nameNode = n.typeName;
            else if (ts.isExpressionWithTypeArguments(n)) nameNode = n.expression;
            else if (ts.isTypeQueryNode(n)) nameNode = n.exprName;
            if (nameNode) {
                const first = ts.isQualifiedName(nameNode) ? nameNode.left : nameNode;
                const name = first.getText(sf);
                const sym = checker.getSymbolAtLocation(first);
                const line = sf.getLineAndCharacterOfPosition(first.getStart(sf)).line + 1;
                if (!sym || !sym.declarations || sym.declarations.length === 0) {
                    unresolved.push({ name, file: rel, line });
                } else if (decls.has(name)) {
                    const target = sym.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(sym) : sym;
                    const ds = target.declarations || [];
                    if (ds.length && ds.every((d) => program.isSourceFileDefaultLibrary(d.getSourceFile())) && !(tree.name === "gen-types" && expectedLibRefs.has(`${rel}:${name}`))) {
                        libShadowed.push({ name, file: rel, line });
                    }
                }
            }
            ts.forEachChild(n, visit);
        };
        visit(sf);
    }
    return { unresolved, libShadowed };
}

const types = loadTree("types");
const gen = loadTree("gen-types");

const report = {
    unresolvedRefs: [],
    libShadowedRefs: [],
    rootExportsMissing: [],
    declarationsMissing: [],
    membersMissing: [],
    membersHidden: [],
    eventsUntyped: [],
    eventsDifferent: [],
    heritage: [],
    anyInGen: [],
    different: [],
};

const countAny = (s) => (s.match(/\bany\b/g) || []).length;

const genRefs = referenceProblems(gen);
report.unresolvedRefs = genRefs.unresolved;
report.libShadowedRefs = genRefs.libShadowed;
const typesRefs = referenceProblems(types);

for (const [name, sym] of types.rootExports) {
    if (!gen.rootExports.has(name)) {
        const decl = sym.declarations && sym.declarations[0];
        report.rootExportsMissing.push({ name, file: decl ? path.relative(types.root, decl.getSourceFile().fileName) : "?", inGenTree: gen.decls.has(name) });
    }
}

const seenMember = new Set();
const eventProbes = [];
for (const [name, entries] of types.decls) {
    for (const entry of entries) {
        const cands = gen.decls.get(name);
        if (!cands) {
            report.declarationsMissing.push({ name, kind: entry.kind, file: entry.file, exported: entry.exported });
            continue;
        }
        const match = bestMatch(entry, cands);
        const tBases = baseNames(types, entry);
        const gBases = baseNames(gen, match);
        if (tBases.join(",") !== gBases.join(",") && (tBases.length || gBases.length)) {
            report.heritage.push({ name, file: entry.file, types: tBases, gen: gBases, genFile: match.file });
        }
        const tSides = sideTypes(types, entry);
        const gSides = sideTypes(gen, match);
        if (entry.kind === "function" && match.kind === "function") {
            const fmt = ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseFullyQualifiedType;
            const a = normType(types.checker.typeToString(tSides.static, undefined, fmt));
            const b = normType(gen.checker.typeToString(gSides.static, undefined, fmt));
            const item = { owner: name, declaredIn: name, side: "function", member: "()", kind: "function", typesType: a, genType: b, file: entry.file, genFile: match.file };
            if (a !== b) {
                report.different.push(item);
                if (countAny(b) > countAny(a)) report.anyInGen.push(item);
            }
            continue;
        }
        for (const side of ["instance", "static"]) {
            if (!tSides[side]) continue;
            const tProps = propsOf(types, tSides[side], entry.node);
            const gProps = propsOf(gen, gSides[side] || gSides.instance, match.node);
            for (const [mname, tp] of tProps) {
                if (tp.access !== "public") continue;
                // Members inherited from a base class are reported once, on the class that declares them,
                // unless the base class itself is missing in gen-types/.
                const own = !tp.owner || tp.owner === name;
                const key = `${tp.owner || name}.${side}.${mname}`;
                const gp = gProps.get(mname);
                const item = { owner: name, declaredIn: tp.owner || name, side, member: mname, kind: tp.kind, typesType: normType(tp.type), file: entry.file, genFile: match.file };
                if (!gp) {
                    if (!own && seenMember.has(key)) continue;
                    if (own) seenMember.add(key);
                    report.membersMissing.push(item);
                } else if (gp.access !== "public") {
                    if (!own) continue;
                    report.membersHidden.push({ ...item, genAccess: gp.access, genType: normType(gp.type) });
                } else {
                    if (!own) continue;
                    if (mname === "on" && side === "instance") collectEvents(entry, match, tp);
                    const a = normType(tp.type), b = normType(gp.type);
                    // on() and once() are compared per event, below.
                    if (a !== b && mname !== "on" && mname !== "once") {
                        report.different.push({ ...item, genType: b, typesOptional: tp.optional, genOptional: gp.optional });
                        if (countAny(b) > countAny(a)) report.anyInGen.push({ ...item, genType: b });
                    }
                }
            }
        }
    }
}

// Events: the string literals in the first parameter of the on() overloads in types/.
function collectEvents(entry, match, tp) {
    const { checker } = types;
    const t = checker.getTypeOfSymbolAtLocation(tp.symbol, entry.node);
    const names = new Set();
    for (const sig of t.getCallSignatures()) {
        const p0 = sig.getParameters()[0];
        if (!p0) continue;
        const pt = checker.getTypeOfSymbolAtLocation(p0, entry.node);
        for (const u of pt.isUnion() ? pt.types : [pt]) if (u.isStringLiteral()) names.add(u.value);
    }
    if (names.size) eventProbes.push({ owner: entry.name, file: entry.file, genFile: match.file, events: [...names] });
}

// Writes a small TypeScript file that subscribes to each event, compiles it against
// the tree, and returns the type of the callback parameter for each event.
function probeEvents(tree, specifier) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xeokit-events-"));
    const lines = [];
    eventProbes.forEach((p, i) => {
        lines.push(`import type { ${p.owner} } from ${JSON.stringify(specifier(p))};`);
        lines.push(`declare const o${i}: ${p.owner};`);
        for (const e of p.events) lines.push(`o${i}.on(${JSON.stringify(e)}, (value) => { value; });`);
    });
    const file = path.join(dir, "probe.ts");
    fs.writeFileSync(file, lines.join("\n"));
    const program = ts.createProgram([file], options);
    const checker = program.getTypeChecker();
    const sf = program.getSourceFile(file);
    const result = [];
    for (const st of sf.statements) {
        if (!ts.isExpressionStatement(st) || !ts.isCallExpression(st.expression)) continue;
        const call = st.expression;
        const fn = call.arguments[1];
        const body = fn.body.statements[0].expression;
        const type = checker.getTypeAtLocation(body);
        // InTypeAlias writes the structure of a named object type, so that a named typedef and
        // an inline object type with the same members compare as equal.
        let text = checker.typeToString(type, body, ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.InTypeAlias);
        if (type.flags & ts.TypeFlags.Any) text = "any";
        result.push(normType(text));
    }
    fs.rmSync(dir, { recursive: true, force: true });
    return result;
}

if (eventProbes.length) {
    const tRes = probeEvents(types, (p) => path.join(types.root, p.file.replace(/\.d\.ts$/, "")));
    const gRes = probeEvents(gen, (p) => path.join(gen.root, p.genFile.replace(/\.d\.ts$/, ".js")));
    let k = 0;
    for (const p of eventProbes) {
        for (const e of p.events) {
            const a = tRes[k], b = gRes[k];
            k++;
            const row = { owner: p.owner, event: e, typesType: a, genType: b, file: p.file };
            if (b === "any" && a !== "any") report.eventsUntyped.push(row);
            else if (a !== b) report.eventsDifferent.push(row);
        }
    }
    report.eventsChecked = k;
}

// Split each category into open and accepted items, with scripts/declarations/accepted.json.
const acceptedPath = path.join(here, "accepted.json");
// --no-accepted ignores accepted.json and reports the raw counts.
const acceptedList = !args.includes("--no-accepted") && fs.existsSync(acceptedPath) ? JSON.parse(fs.readFileSync(acceptedPath, "utf8")) : {};
const keyOf = {
    rootExportsMissing: (r) => r.name,
    declarationsMissing: (r) => r.name,
    membersMissing: (r) => `${r.owner}.${r.member}`,
    eventsUntyped: (r) => `${r.owner}.${r.event}`,
    eventsDifferent: (r) => `${r.owner}.${r.event}`,
    anyInGen: (r) => `${r.owner}.${r.member}`,
    heritage: (r) => r.name,
};
const accepted = {};
const staleAccepted = [];
for (const [cat, keyFn] of Object.entries(keyOf)) {
    const list = acceptedList[cat] || {};
    const seen = new Set();
    accepted[cat] = [];
    report[cat] = report[cat].filter((r) => {
        const k = keyFn(r);
        if (list[k]) {
            seen.add(k);
            accepted[cat].push({ ...r, reason: list[k] });
            return false;
        }
        return true;
    });
    for (const k of Object.keys(list)) if (!seen.has(k)) staleAccepted.push(`${cat}: ${k}`);
}

const summary = {
    unresolvedRefs: report.unresolvedRefs.length,
    libShadowedRefs: report.libShadowedRefs.length,
    typesUnresolvedRefs: typesRefs.unresolved.length,
    typesLibShadowedRefs: typesRefs.libShadowed.length,
    typesFiles: listDts(types.root).length,
    genFiles: listDts(gen.root).length,
    rootExportsMissing: report.rootExportsMissing.length,
    declarationsMissing: report.declarationsMissing.length,
    membersMissing: report.membersMissing.length,
    membersHidden: report.membersHidden.length,
    eventsChecked: report.eventsChecked || 0,
    eventsUntyped: report.eventsUntyped.length,
    eventsDifferent: report.eventsDifferent.length,
    heritage: report.heritage.length,
    anyInGen: report.anyInGen.length,
    different: report.different.length,
    accepted: Object.values(accepted).reduce((n, a) => n + a.length, 0),
};

if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify({ summary, ...report }, null, 2));

const out = [];
const line = (s) => out.push(s);
line(`types/ ${summary.typesFiles} files, gen-types/ ${summary.genFiles} files`);
line(`open items (accepted items from accepted.json in brackets):`);
for (const [k, v] of Object.entries(summary)) {
    if (k.endsWith("Files") || k === "accepted") continue;
    line(`  ${k.padEnd(20)} ${v}${accepted[k] && accepted[k].length ? `  (+${accepted[k].length} accepted)` : ""}`);
}
const section = (title, rows, fmt) => {
    if (!rows.length) return;
    line(`\n## ${title} (${rows.length})`);
    for (const r of rows) line("  " + fmt(r));
};
section("unresolved type references in gen-types/ (the user gets any)", report.unresolvedRefs, (r) => `${r.name}  [${r.file}:${r.line}]`);
section("references in gen-types/ that resolve to a DOM or ES type of the same name", report.libShadowedRefs, (r) => `${r.name}  [${r.file}:${r.line}]`);
section("unresolved type references in types/", typesRefs.unresolved, (r) => `${r.name}  [${r.file}:${r.line}]`);
section("references in types/ that resolve to a DOM or ES type of the same name", typesRefs.libShadowed, (r) => `${r.name}  [${r.file}:${r.line}]`);
section("root exports missing", report.rootExportsMissing, (r) => `${r.name}  [${r.file}]${r.inGenTree ? "  (declared in gen-types/, not exported from the root)" : ""}`);
section("declarations missing", report.declarationsMissing, (r) => `${r.kind} ${r.name}${r.exported ? "" : " (not exported)"}  [${r.file}]`);
section("members missing", report.membersMissing, (r) => `${r.owner}${r.declaredIn !== r.owner ? `(via ${r.declaredIn})` : ""}${r.side === "static" ? " static" : ""}.${r.member}: ${r.typesType}  [${r.file}]`);
section("members hidden in gen-types/", report.membersHidden, (r) => `${r.owner}.${r.member} is ${r.genAccess}  [${r.genFile}]`);
section("events: typed in types/, any in gen-types/", report.eventsUntyped, (r) => `${r.owner} "${r.event}": ${r.typesType}`);
section("events: value types differ", report.eventsDifferent, (r) => `${r.owner} "${r.event}": ${r.typesType}  <>  ${r.genType}`);
section("heritage differs", report.heritage, (r) => `${r.name}: types/ extends ${r.types.join(", ") || "-"}; gen-types/ extends ${r.gen.join(", ") || "-"}`);
section("typed in types/, any in gen-types/", report.anyInGen, (r) => `${r.owner}.${r.member}: ${r.typesType}  <>  ${r.genType}`);
if (verbose) for (const [cat, rows] of Object.entries(accepted)) section(`accepted: ${cat}`, rows, (r) => `${keyOf[cat](r)}: ${r.reason}`);
section("accepted.json entries that no longer match anything", staleAccepted, (r) => r);
if (verbose) section("different", report.different, (r) => `${r.owner}.${r.member}: ${r.typesType}  <>  ${r.genType}`);
process.stdout.on("error", () => {});
process.stdout.write(out.join("\n") + "\n");

// --check: exit 1 while a missing type is open. "different" items are not part of this check.
const openMissing = ["unresolvedRefs", "libShadowedRefs", "rootExportsMissing", "declarationsMissing", "membersMissing", "membersHidden", "eventsUntyped", "anyInGen"]
    .reduce((n, k) => n + summary[k], 0);
if (args.includes("--check") && (openMissing > 0 || staleAccepted.length > 0)) process.exitCode = 1;
