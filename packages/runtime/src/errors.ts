/** Says in which line of the program an error happened. */
export function reportError(error: unknown, line: number | undefined): void {
  if (line === undefined) console.error(error);
  else console.error(`Line ${line} of the program:`, error);
}

/** Same thing as `run`, whose errors say from which line of the program it comes, and stop there. */
export function reporting<Args extends unknown[]>(app: { line?: number }, run: (...args: Args) => void): (...args: Args) => void {
  const { line } = app;
  return (...args) => {
    try {
      run(...args);
    } catch (error) {
      reportError(error, line);
    }
  };
}
