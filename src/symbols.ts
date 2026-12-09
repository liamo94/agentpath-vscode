import { LineRange } from './format';

/** Simplified vscode.DocumentSymbol with 1-based lines. */
export interface SymbolNode {
  name: string;
  start: number;
  end: number;
  /** Variables, properties and the like: only named when they're top-level, never as a nested location. */
  minor: boolean;
  children: SymbolNode[];
}

/** Dotted path of the innermost symbol that contains the whole range, e.g. `AuthService.login`. */
export function enclosingSymbol(symbols: SymbolNode[], range: LineRange): string | undefined {
  const names: string[] = [];
  let level = symbols;
  for (let depth = 0; ; depth++) {
    const candidates = level.filter(
      (s) => s.start <= range.start && s.end >= range.end && (depth === 0 || !s.minor),
    );
    if (candidates.length === 0) {
      break;
    }
    const innermost = candidates.reduce((a, b) => (b.end - b.start < a.end - a.start ? b : a));
    names.push(innermost.name);
    level = innermost.children;
  }
  return names.length ? names.join('.') : undefined;
}
