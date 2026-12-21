/**
 * React effects must return nothing or a cleanup function. An expression-bodied effect returns whatever its call
 * returns (Chromium's scrollIntoView now returns a Promise: "destroy is not a function"), and an async effect returns
 * a Promise. This checks every useEffect / useLayoutEffect of the renderer, and that the preload's subscription
 * returns an unsubscribe function.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const renderer = join(__dirname, '../src/renderer');
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(n) ? [p] : [];
  });
}

/** Effects whose callback is async, or not a block (so it returns its expression). */
export function badEffects(file: string, text: string): string[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: string[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n) && /^(React\.)?use(Layout)?Effect$/.test(n.expression.getText())) {
      const fn = n.arguments[0];
      const line = sf.getLineAndCharacterOfPosition(n.getStart()).line + 1;
      if (fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) {
        if (fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)) out.push(`${file}:${line} async effect`);
        else if (!ts.isBlock(fn.body)) out.push(`${file}:${line} expression-bodied effect`);
        else {
          // Every `return x` directly in the effect returns a function (or nothing).
          const check = (m: ts.Node): void => {
            if (ts.isFunctionLike(m) && m !== fn) return;
            if (ts.isReturnStatement(m) && m.expression && !ts.isArrowFunction(m.expression) && !ts.isFunctionExpression(m.expression) && !ts.isIdentifier(m.expression)) {
              out.push(`${file}:${sf.getLineAndCharacterOfPosition(m.getStart()).line + 1} effect returns ${m.expression.getText().slice(0, 40)}`);
            }
            ts.forEachChild(m, check);
          };
          ts.forEachChild(fn.body, check);
        }
      } else if (fn) out.push(`${file}:${line} effect callback is not an inline function`);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

describe('React effects', () => {
  it('every renderer effect returns nothing or a cleanup function', () => {
    const bad = files(renderer).flatMap((f) => badEffects(relative(renderer, f), readFileSync(f, 'utf8')));
    expect(bad).toEqual([]);
  });

  it('the check catches the patterns that break', () => {
    expect(badEffects('x.tsx', 'useEffect(() => el.scrollIntoView(), [a]);')).toHaveLength(1);
    expect(badEffects('x.tsx', 'useEffect(async () => { await x(); }, []);')).toHaveLength(1);
    expect(badEffects('x.tsx', 'useEffect(() => { return load(); }, []);')).toHaveLength(1);
    expect(badEffects('x.tsx', 'useEffect(() => { const t = setInterval(f, 1); return () => clearInterval(t); }, []);')).toEqual([]);
  });

  it('the preload subscription returns an unsubscribe function', () => {
    const text = readFileSync(join(__dirname, '../src/preload/index.ts'), 'utf8');
    expect(text).toMatch(/onEvent\(listener[^)]*\)[^{]*\{[\s\S]*return \(\) => ipcRenderer\.removeListener/);
    const ipc = readFileSync(join(__dirname, '../src/shared/ipc.ts'), 'utf8');
    expect(ipc).toMatch(/onEvent\(listener: \(ev: NbtEvent\) => void\): \(\) => void;/);
  });
});
