// Module customization hooks (run on Node's loader thread): transpile .tsx on the fly with the
// project's own `typescript` devDependency, since Node's type stripping does not handle JSX.
// Registered by ./tsx-loader.ts. Not a test file: the npm test glob only picks *.test.ts.
import { readFile } from "node:fs/promises";
import ts from "typescript";

const compilerOptions = {
  jsx: ts.JsxEmit.ReactJSX,
  module: ts.ModuleKind.ESNext,
  target: ts.ScriptTarget.ES2022,
  verbatimModuleSyntax: false,
  sourceMap: false,
  inlineSourceMap: true,
};

export async function load(url, context, nextLoad) {
  if (!new URL(url).pathname.endsWith(".tsx")) return nextLoad(url, context);
  const src = await readFile(new URL(url), "utf8");
  const { outputText } = ts.transpileModule(src, { compilerOptions, fileName: new URL(url).pathname });
  return { format: "module", source: outputText, shortCircuit: true };
}
