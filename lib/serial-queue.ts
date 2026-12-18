export function serialQueue() {
  let tail: Promise<unknown> = Promise.resolve();
  return function serialize<Args extends unknown[], Result>(run: (...args: Args) => Promise<Result>) {
    return (...args: Args): Promise<Result> => {
      const next = tail.then(() => run(...args));
      tail = next.catch(() => {});
      return next;
    };
  };
}
