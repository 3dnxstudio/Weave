import { encode } from "uqr";

/**
 * QR code to print in a terminal. Always black on white, as some phones cannot read the opposite, whatever the
 * colors of the terminal. A character holds two modules, one above the other, which makes them square.
 */
export function terminalQr(text: string): string {
  const { data } = encode(text, { border: 2 });
  const lines: string[] = [];
  for (let y = 0; y < data.length; y += 2) {
    const line = data[y]!.map((top, x) => {
      const bottom = data[y + 1]?.[x] ?? false;
      return top ? (bottom ? "\u2588" : "\u2580") : bottom ? "\u2584" : " ";
    });
    lines.push(`\x1b[30;107m${line.join("")}\x1b[0m`);
  }
  return lines.join("\n");
}
