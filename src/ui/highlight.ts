import bouquet from '../geometry/bouquetGenerator.ts?raw';
import rose from '../geometry/roseGenerator.ts?raw';
import scene from '../scene/BinaryBouquetScene.ts?raw';
import shader from '../shaders/glyphShader.ts?raw';

/** The Code View shows this site's real source, not a mock-up. */
const FILES: [string, string][] = [
  ['src/geometry/roseGenerator.ts', rose],
  ['src/shaders/glyphShader.ts', shader],
  ['src/geometry/bouquetGenerator.ts', bouquet],
  ['src/scene/BinaryBouquetScene.ts', scene],
];

export type Token = [cls: string, text: string];

const PATTERN = new RegExp([
  '(\\/\\/.*$|\\/\\*.*?\\*\\/|^\\s*\\/?\\*.*$)', // comments
  "('(?:[^'\\\\]|\\\\.)*'|\"(?:[^\"\\\\]|\\\\.)*\")", // strings
  '(\\b(?:const|let|for|of|if|else|return|new|import|from|export|function|class|private|extends|interface|type|this|void|uniform|attribute|varying|precision|highp|struct|discard)\\b)',
  '(\\b(?:float|int|vec2|vec3|vec4|mat3|mat4|sampler2D|number|string|boolean|THREE|Math)\\b)',
  '(\\b\\d+\\.?\\d*(?:e-?\\d+)?\\b)',
  '(\\b[a-zA-Z_]\\w*(?=\\())', // calls
].join('|'), 'g');
const CLASSES = ['c', 's', 'k', 't', 'n', 'f'];

function tokenize(line: string): Token[] {
  const out: Token[] = [];
  let at = 0;
  for (const m of line.matchAll(PATTERN)) {
    if (m.index > at) out.push(['', line.slice(at, m.index)]);
    out.push([CLASSES[m.slice(1).findIndex((g) => g !== undefined)] ?? '', m[0]]);
    at = m.index + m[0].length;
  }
  if (at < line.length) out.push(['', line.slice(at)]);
  return out;
}

export const CODE_LINES: Token[][] = FILES.flatMap(([name, src]) => [
  [['c', `// ----- ${name} -----`]] as Token[],
  ...src.trimEnd().split('\n').map(tokenize),
  [] as Token[],
]);
