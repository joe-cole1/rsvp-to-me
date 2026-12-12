// #986/#999 root cause: new console calls and error text hidden in otherwise
// structured metadata silently bypassed #981. Runtime schemas remain authoritative.
import { readdirSync, readFileSync } from "node:fs";
import ts from "typescript";
import { expect, it } from "vitest";

const developmentTags = new Map([
  [
    "lib/email.ts",
    ["[email:dev]", "[email:dev-test]", "[auth:magic-link-fallback]", "[admin:welcome-email]"],
  ],
  ["lib/sms.ts", ["[sms:dev]"]],
]);
function developmentOnly(call: ts.CallExpression, path: string) {
  const first = call.arguments[0];
  const prefix =
    first &&
    (ts.isStringLiteral(first)
      ? first.text
      : ts.isTemplateExpression(first)
        ? first.head.text
        : "");
  if (!developmentTags.get(path)?.some((tag) => prefix?.startsWith(tag))) return false;
  for (let n: ts.Node = call; n.parent; n = n.parent) {
    const p = n.parent;
    if (ts.isIfStatement(p) && p.thenStatement === n) {
      const condition = p.expression;
      const guard =
        ts.isBinaryExpression(condition) &&
        condition.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
          ? condition.right
          : condition;
      if (
        ts.isBinaryExpression(guard) &&
        guard.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken &&
        guard.left.getText() === "process.env.NODE_ENV" &&
        ts.isStringLiteral(guard.right) &&
        guard.right.text === "production"
      )
        return true;
    }
  }
  return false;
}
function violations(path: string, source: string) {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const first = file.statements[0];
  if (
    first &&
    ts.isExpressionStatement(first) &&
    ts.isStringLiteral(first.expression) &&
    first.expression.text === "use client"
  )
    return [];
  const problems: string[] = [];
  function report(n: ts.Node) {
    problems.push(path + ":" + (file.getLineAndCharacterOfPosition(n.getStart()).line + 1));
  }
  function isCaught(n: ts.Identifier) {
    for (let p: ts.Node | undefined = n.parent; p; p = p.parent) {
      if (ts.isCatchClause(p) && p.variableDeclaration?.name.getText() === n.text) return true;
      if (
        ts.isArrowFunction(p) &&
        ts.isCallExpression(p.parent) &&
        ts.isPropertyAccessExpression(p.parent.expression) &&
        p.parent.expression.name.text === "catch" &&
        p.parameters[0]?.name.getText() === n.text
      )
        return true;
    }
    return false;
  }
  function unsafe(n: ts.Node): boolean {
    if (
      ts.isCallExpression(n) &&
      ["safeErrorFields", "requestErrorFields", "deliveryErrorFields", "backupFields"].includes(
        n.expression.getText()
      )
    )
      return false;
    if (
      ts.isIdentifier(n) &&
      (isCaught(n) || /^(err|error|cause|caught|exception)$/i.test(n.text)) &&
      !(ts.isPropertyAssignment(n.parent) && n.parent.name === n)
    )
      return true;
    if (
      (ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n)) &&
      ["message", "stack", "cause", "stderr", "stdout", "cmd"].includes(
        ts.isPropertyAccessExpression(n)
          ? n.name.text
          : ts.isStringLiteral(n.argumentExpression)
            ? n.argumentExpression.text
            : ""
      )
    )
      return true;
    if (
      ts.isCallExpression(n) &&
      ["String", "JSON.stringify", "format", "inspect"].includes(n.expression.getText())
    )
      return true;
    return ts.forEachChild(n, (c) => unsafe(c) || undefined) ?? false;
  }
  function visit(n: ts.Node) {
    if (ts.isIdentifier(n) && n.text === "console") {
      const parent = n.parent,
        call = parent.parent;
      const direct =
        ts.isPropertyAccessExpression(parent) &&
        parent.expression === n &&
        ts.isCallExpression(call) &&
        call.expression === parent;
      const sink =
        path === "lib/logger.ts" &&
        direct &&
        call.arguments.length === 1 &&
        call.arguments[0].getText() === "line";
      if (
        !sink &&
        !(direct && ["info", "log"].includes(parent.name.text) && developmentOnly(call, path))
      )
        report(n);
    }
    if (
      ts.isPropertyAccessExpression(n) &&
      ["process.stdout", "process.stderr"].includes(n.getText())
    )
      report(n);
    if (ts.isCallExpression(n)) {
      const callee = n.expression;
      if (
        (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) &&
        callee.expression.getText() === "logger"
      ) {
        if (
          !n.arguments[0] ||
          !ts.isStringLiteral(n.arguments[0]) ||
          n.arguments.slice(1).some(unsafe)
        )
          report(n);
      }
      if (
        ts.isIdentifier(callee) &&
        callee.text === "logSafe" &&
        (!n.arguments[0] || !ts.isStringLiteral(n.arguments[0]))
      )
        report(n);
    }
    ts.forEachChild(n, visit);
  }
  visit(file);
  return problems;
}

it("restricts application output to structured events and guarded local delivery", () => {
  const paths = ["instrumentation.ts", "proxy.ts"];
  for (const dir of ["app", "lib", "components", "emails", "i18n"]) {
    for (const name of readdirSync(dir, { recursive: true, encoding: "utf8" })) {
      if (/\.[cm]?[tj]sx?$/.test(name) && !name.startsWith("generated/"))
        paths.push(dir + "/" + name);
    }
  }
  const problems: string[] = [];
  for (const path of paths) {
    const source = readFileSync(path, "utf8");
    if (/console|logger|logSafe|stdout|stderr/.test(source))
      problems.push(...violations(path, source));
  }
  expect(problems).toEqual([]);
});
it.each([
  "try { task() } catch (problem) { logger.warn('oops',{details:problem}) }",
  "task().catch(fault=>logger.warn('oops',fault))",
  "logger.warn('oops',{reason:problem['message']})",
  "console.error('oops', caught)",
  "console['warn'](failure)",
  "const {log}=console",
  "process.stderr.write(value)",
  "logger.error('auth.delivery_failed',err)",
  "logger.warn('oops',{error:problem.message})",
  "logger.warn('oops',{reason:String(value)})",
  "logger.error('oops',{details:JSON.stringify(value)})",
  "logger.info(userInput)",
  "logSafe(userInput)",
  'console.log("[email:dev]", data)',
  'if(process.env.NODE_ENV === "production")console.log("[email:dev]", data)',
])("rejects %s", (code) => expect(violations("lib/email.ts", code)).not.toHaveLength(0));
it("allows non-log error handling, safe projections and intentional local output", () => {
  expect(
    violations(
      "lib/email.ts",
      `
 if(process.env.NODE_ENV !== "production"){console.log("[email:dev]", payload)}
 try { work() } catch(error) { logger.error("effects.search_failed",safeErrorFields(error));return error.message==="expected"; }
 `
    )
  ).toEqual([]);
  expect(violations("app/client.tsx", '"use client"; console.error(err)')).toEqual([]);
});
