// The rules of hooks, checked on the source: in every component of the app's
// pages, no hook is called after the component may have returned early (React
// then counts more hooks on a later render and the page goes blank, as it did
// when a business came from the pool).
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

const isHook = (name: string) => /^use[A-Z]/.test(name);

/** Hook calls in a statement, not counting those inside nested functions (callbacks, inner components). */
function hookCalls(node: ts.Node, out: string[] = []): string[] {
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && isHook(node.expression.text)) out.push(node.expression.text);
  if (ts.isFunctionLike(node)) return out;
  ts.forEachChild(node, (child) => void hookCalls(child, out));
  return out;
}

/** Whether a statement may return from the component (not from a nested function). */
function mayReturn(node: ts.Node): boolean {
  if (ts.isReturnStatement(node)) return true;
  if (ts.isFunctionLike(node)) return false;
  let found = false;
  ts.forEachChild(node, (child) => {
    found ||= mayReturn(child);
  });
  return found;
}

function hooksAfterAReturn(file: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(file, "utf-8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const problems: string[] = [];
  const check = (name: string, body: ts.Block) => {
    let returned = false;
    for (const statement of body.statements) {
      if (returned) for (const hook of hookCalls(statement)) problems.push(`${name}: ${hook} (line ${source.getLineAndCharacterOfPosition(statement.getStart()).line + 1})`);
      if (mayReturn(statement)) returned = true;
    }
  };
  const visit = (node: ts.Node) => {
    if (ts.isFunctionDeclaration(node) && node.name && /^[A-Z]/.test(node.name.text) && node.body) check(node.name.text, node.body);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return problems;
}

describe("the rules of hooks", () => {
  const files = [...readdirSync(__dirname).filter((f) => f.endsWith(".tsx")).map((f) => join(__dirname, f)), join(__dirname, "..", "Page.tsx")];
  for (const file of files) {
    it(`no hook after an early return in ${file.split("/").slice(-2).join("/")}`, () => {
      expect(hooksAfterAReturn(file)).toEqual([]);
    });
  }
  it("the check finds one (the countdown's hook placed after App's early returns)", () => {
    const file = join(__dirname, "..", "..", "node_modules", ".hooks-check.tsx");
    const code = "export function App() {\n  const [a] = useState(0);\n  if (!a) return null;\n  const late = useRef(0);\n  return late;\n}\n";
    require("node:fs").writeFileSync(file, code);
    try {
      expect(hooksAfterAReturn(file)).toEqual(["App: useRef (line 4)"]);
    } finally {
      require("node:fs").rmSync(file, { force: true });
    }
  });
});
