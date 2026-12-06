// Looks at the declarations from the point of view of a TypeScript user of the SDK.
//
// Each file in cases/ imports "@xeokit/xeokit-sdk". tsconfig.types.json maps that name
// to types/index.d.ts, tsconfig.gen.json maps it to gen-types/index.d.ts. The script
// compiles the cases against both trees with "strict": true and prints:
//   - the type of each expression that a "//   ^?" query line points at, for both trees
//   - the compiler errors in the cases, for each tree
//
// Usage (from the repository root, after "npm --prefix scripts/declarations run generate"):
//   node scripts/declarations/consumer/check.mjs [case-name-filter] [--lib-check] [--errors-only]
//
// --lib-check      also type-checks the declaration trees (skipLibCheck: false) and counts their errors.
// --gen-dir <dir>  uses <dir>/index.d.ts in place of gen-types/, for example a tree generated from an older commit.
// The exit code is 1 if a case compiles against types/ and not against gen-types/.

import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ts = require("typescript");

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const libCheck = args.includes("--lib-check");
const errorsOnly = args.includes("--errors-only");
const genDir = args.includes("--gen-dir") ? path.resolve(args[args.indexOf("--gen-dir") + 1]) : null;
const filter = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--gen-dir");

function load(tree) {
    const configPath = path.join(here, `tsconfig.${tree}.json`);
    const cfg = ts.readConfigFile(configPath, ts.sys.readFile);
    const parsed = ts.parseJsonConfigFileContent(cfg.config, ts.sys, here);
    if (libCheck) parsed.options.skipLibCheck = false;
    if (tree === "gen" && genDir) parsed.options.paths = { "@xeokit/xeokit-sdk": [path.join(genDir, "index.d.ts")] };
    const program = ts.createProgram(parsed.fileNames, parsed.options);
    return { tree, program, checker: program.getTypeChecker(), files: parsed.fileNames.filter((f) => !filter || path.basename(f).includes(filter)) };
}

function queries(sf) {
    const out = [];
    const lines = sf.text.split("\n");
    lines.forEach((l, i) => {
        const m = /^(\s*\/\/\s*)\^\?/.exec(l);
        if (!m || i === 0) return;
        const col = l.indexOf("^");
        const pos = sf.getPositionOfLineAndCharacter(i - 1, col);
        out.push({ line: i, pos });
    });
    return out;
}

function nodeAt(sf, pos) {
    let found;
    const visit = (n) => {
        if (pos >= n.getStart(sf) && pos < n.getEnd()) {
            found = n;
            ts.forEachChild(n, visit);
        }
    };
    visit(sf);
    return found;
}

function typeAt(t, sf, pos) {
    const n = nodeAt(sf, pos);
    if (!n) return { expr: "?", type: "?" };
    const type = t.checker.getTypeAtLocation(n);
    const flags = ts.TypeFormatFlags.NoTruncation;
    let text = t.checker.typeToString(type, n, flags);
    // An unresolved type name prints as the name, but it behaves as "any".
    if (type.flags & ts.TypeFlags.Any && type.intrinsicName === "error") text = text === "any" ? "any (the expression has an error)" : `any (unresolved name ${text})`;
    const sym = t.checker.getSymbolAtLocation(n);
    if (sym && (sym.flags & (ts.SymbolFlags.Method | ts.SymbolFlags.Function))) {
        const sigs = type.getCallSignatures();
        if (sigs.length > 1) text = sigs.map((s) => t.checker.signatureToString(s, n, flags)).join("\n      | ");
    }
    return { expr: n.getText(sf), type: text.replace(/import\("[^"]*"\)\./g, "") };
}

function diagText(d) {
    const msg = ts.flattenDiagnosticMessageText(d.messageText, "\n        ");
    if (!d.file) return `TS${d.code} ${msg}`;
    const { line, character } = d.file.getLineAndCharacterOfPosition(d.start);
    return `${path.relative(here, d.file.fileName)}:${line + 1}:${character + 1} TS${d.code} ${msg}`;
}

const trees = [load("types"), load("gen")];
const out = [];
let regressions = 0;

for (const file of trees[0].files) {
    const name = path.relative(here, file);
    out.push(`\n=== ${name}`);
    const per = trees.map((t) => {
        const sf = t.program.getSourceFile(file);
        const diags = [...t.program.getSyntacticDiagnostics(sf), ...t.program.getSemanticDiagnostics(sf)];
        return { t, sf, diags };
    });
    if (!errorsOnly) {
        for (const q of queries(per[0].sf)) {
            const a = typeAt(per[0].t, per[0].sf, q.pos);
            const b = typeAt(per[1].t, per[1].sf, q.pos);
            const same = a.type === b.type;
            out.push(`  ${same ? "=" : "≠"} line ${q.line}: ${a.expr}`);
            out.push(`      types/     ${a.type}`);
            if (!same) out.push(`      gen-types/ ${b.type}`);
        }
    }
    for (const p of per) {
        out.push(`  errors against ${p.t.tree === "types" ? "types/" : "gen-types/"}: ${p.diags.length}`);
        for (const d of p.diags) out.push("    " + diagText(d));
    }
    if (per[0].diags.length === 0 && per[1].diags.length > 0) regressions++;
}

if (libCheck) {
    for (const t of trees) {
        const all = t.program.getSemanticDiagnostics().filter((d) => d.file && d.file.fileName.endsWith(".d.ts") && !d.file.fileName.includes("node_modules") && !t.program.isSourceFileDefaultLibrary(d.file));
        const byFile = new Map();
        for (const d of all) {
            const f = genDir && d.file.fileName.startsWith(genDir) ? "gen-dir/" + path.relative(genDir, d.file.fileName) : path.relative(path.resolve(here, "../../.."), d.file.fileName);
            byFile.set(f, (byFile.get(f) || 0) + 1);
        }
        out.push(`\n=== declaration errors in ${t.tree === "types" ? "types/" : "gen-types/"} with skipLibCheck: false: ${all.length}`);
        for (const [f, n] of [...byFile].sort((a, b) => b[1] - a[1]).slice(0, 25)) out.push(`  ${String(n).padStart(4)}  ${f}`);
        if (args.includes("--verbose")) for (const d of all) out.push("    " + diagText(d));
    }
}

out.push(`\ncases that compile against types/ and fail against gen-types/: ${regressions}`);
process.stdout.on("error", () => {});
process.stdout.write(out.join("\n") + "\n");
process.exitCode = regressions ? 1 : 0;
