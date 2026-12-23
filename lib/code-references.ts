/**
 * Where an error happened, as `file:line:column` inside the app. Stack text can be
 * forged, and its message lines can hold personal data, so nothing is copied from it
 * on trust: a reference counts only when that file exists in a code directory and is
 * large enough to have the position. Function names are never kept.
 *
 * A release build names the bundle (`.next/server/chunks/…`), a source checkout or a
 * startup script the source file.
 */
const MAX_REFERENCES = 5;
const CODE_FILE =
  /^(?:\.next[\w.-]*|app|components|i18n|lib|prisma|scripts)\/.+\.(?:c|m)?[jt]sx?$|^(?:instrumentation|proxy)\.ts$/;
// `at name (/file:1:2)`, `at /file:1:2` or `at async /file:1:2`. Folders such as `(app)`
// are part of real paths, so brackets are allowed; the file check decides.
const POSITION = /^\s+at (?:.*?\(|(?:async )?)(?:file:\/\/)?(\/.+):(\d{1,7}):(\d{1,7})\)?$/;
// Loaded at run time, so the bundler neither traces the project nor ships them to a browser.
const fs = () => process.getBuiltinModule("node:fs");
const path = () => process.getBuiltinModule("node:path");

function reference(file: string, line: number, column: number): string | undefined {
  const relative = path().relative(process.cwd(), file).replaceAll("\\", "/");
  if (!CODE_FILE.test(relative)) return;
  const stat = fs().statSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile() || line < 1 || line > stat.size || column > stat.size) return;
  return `${relative}:${line}:${column}`;
}

/** Also used by the logger to check a value again before writing it. */
export function isCodeReference(value: string): boolean {
  try {
    const match = /^(.+):(\d{1,7}):(\d{1,7})$/.exec(value);
    return (
      !!match &&
      reference(path().resolve(process.cwd(), match[1]), Number(match[2]), Number(match[3])) ===
        value
    );
  } catch {
    return false;
  }
}

export function codeReferences(error: Error): string[] {
  const stack = error.stack;
  if (typeof stack !== "string") return [];
  const found: string[] = [];
  // Error.stackTraceLimit is 10; a longer text is not a normal stack.
  for (const row of stack.split("\n", 200)) {
    const match = POSITION.exec(row);
    const value = match && reference(match[1], Number(match[2]), Number(match[3]));
    if (value && !found.includes(value)) found.push(value);
    if (found.length === MAX_REFERENCES) break;
  }
  return found;
}
