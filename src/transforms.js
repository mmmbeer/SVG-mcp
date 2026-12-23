import svgpath from "svgpath";

const arity = {
  matrix: [6],
  translate: [1, 2],
  scale: [1, 2],
  rotate: [1, 3],
  skewX: [1],
  skewY: [1],
};
const number = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

// Consume one command at the current offset. Never retry at a later position
// or pass arbitrary whitespace and malformed arguments to svgpath's parser.
export function transformPath(data, value, message) {
  const command = /(matrix|translate|rotate|scale|skew[XY])\s*\(([^()]*)\)\s*/y;
  const input = value?.trim();
  if (!input) throw Error(message);
  const parts = [];
  while (command.lastIndex < input.length) {
    const match = command.exec(input);
    if (!match) throw Error(message);
    const [, name, body] = match;
    const args = body.trim().split(/[\s,]+/, 7);
    if (
      !arity[name].includes(args.length) ||
      /,\s*,/.test(body) ||
      !args.every((arg) => number.test(arg) && Number.isFinite(Number(arg)))
    )
      throw Error(message);
    parts.push(name + "(" + args.join(" ") + ")");
  }
  return svgpath(data).transform(parts.join(" "));
}
