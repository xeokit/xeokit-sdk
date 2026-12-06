# Declaration tooling

This folder generates TypeScript declarations (`.d.ts` files) from the JSDoc comments in `src/`. It also compares the result with the hand-written declarations in `types/`. Two scripts do the comparison: one for the tools and one from the view of a TypeScript user.

The root `package.json` does not depend on this folder. The folder has its own `package.json` and lock file.

## Install

Run these commands from the repository root:

```sh
npm ci
npm ci --prefix scripts/declarations
```

## Generate

```sh
npm --prefix scripts/declarations run generate
```

The command writes `gen-types/`. Git ignores that folder.

## Compare with types/

```sh
npm --prefix scripts/declarations run compare
npm --prefix scripts/declarations run compare -- --verbose
npm --prefix scripts/declarations run compare -- --check
```

`compare.mjs` reads both trees with the TypeScript compiler API. It reports the types that `types/` declares and `gen-types/` does not:

| Category | Meaning |
| --- | --- |
| `unresolvedRefs` | A type name in `gen-types/` that does not resolve. The user gets `any`. |
| `libShadowedRefs` | A type name that resolves to a DOM type of the same name. The SDK also declares a class with that name, for example `Node`. |
| `rootExportsMissing` | A name that `types/` exports from the package root and `gen-types/` does not. |
| `declarationsMissing` | A class, type, function or constant that `gen-types/` does not declare. |
| `membersMissing` | A member of a matched declaration that `gen-types/` does not declare. |
| `eventsUntyped` | An event of an `on()` method. The callback value is typed in `types/` and `any` in `gen-types/`. |
| `anyInGen` | A member or function that `types/` types and `gen-types/` types as `any`. |
| `heritage` | The `extends` or `implements` clauses differ. |
| `different` | Both trees declare the member, with different types. `--verbose` lists them. |

`accepted.json` lists the differences that stay. Each entry has the reason. In most entries, the code proves `types/` wrong. The report counts accepted entries apart from open entries.

`--check` makes the command usable in CI. If a missing type is open, the command exits with 1. If an entry in `accepted.json` no longer matches anything, the command also exits with 1. If you remove a difference, remove its entry too.

## Look at it as a TypeScript user

```sh
npm --prefix scripts/declarations run consumer
npm --prefix scripts/declarations run consumer -- 03-events
npm --prefix scripts/declarations run consumer -- --lib-check --errors-only
npm --prefix scripts/declarations run consumer -- --gen-dir /path/to/other/gen-types
```

Each file in `consumer/cases/` imports `@xeokit/xeokit-sdk` the way an application does. The script compiles each case twice with `"strict": true`, once against `types/` and once against `gen-types/`. Put a line `//   ^?` under an expression. The script then prints the type of the expression in both trees, as the editor shows it.

- `--lib-check` also compiles the declaration trees with `skipLibCheck: false`. This is the TypeScript default, so many users get these errors.
- `--gen-dir` uses another generated tree, for example one generated from an older commit or from a combination of branches.

If a case compiles against `types/` and fails against `gen-types/`, the command exits with 1.

## Normalize for a text diff

```sh
npm --prefix scripts/declarations run normalize
```

ESLint removes comments and formatting from `gen-types/` and `types/` so that a text diff is readable.

Warning: run this command only on a copy. It changes the files in `types/` in place.

## Patterns for JSDoc that tsc reads

- Import a type that the file uses only in JSDoc with a type-only tag: `/** @import { Scene } from "./scene/Scene.js" */`. A name without an import becomes `any` in the declaration.
- Do not write `math.name = value` after the `math` object literal. tsc then drops all other members of `math` from the declaration. Add such members with `Object.assign(math, { ... })`.
- If a default parameter value calls `math`, give the parameter a JSDoc type. Without the type, `math` refers to itself and becomes `any`.
- Write array types as `{Number[]}`. tsc does not read `{Array(Number)}`.
- Declare the events of a component subclass with a typedef and an `@extends` tag, for example `@extends {Component<SceneEvents>}`. Each property of the typedef is an event name. Its type is the value that the callback gets. `Plugin` works the same way.
