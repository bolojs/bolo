/** Lenient shell-word splitter for terminal input: quotes group arguments; shell syntax tokens stay separate. */
export const splitShellWords = (input: string): string[] => {
  const args: string[] = [];
  let current = "";
  let hasToken = false;
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index]!;
    if (/\s/.test(char)) {
      if (hasToken) {
        args.push(current);
        current = "";
        hasToken = false;
      }
      continue;
    }
    hasToken = true;
    if (char === "'") {
      index += 1;
      while (index < input.length && input[index] !== "'") {
        current += input[index];
        index += 1;
      }
      continue;
    }
    if (char === '"') {
      index += 1;
      while (index < input.length && input[index] !== '"') {
        if (
          input[index] === "\\" &&
          index + 1 < input.length &&
          /["\\$`]/.test(input[index + 1]!)
        ) {
          current += input[index + 1];
          index += 2;
        } else {
          current += input[index];
          index += 1;
        }
      }
      continue;
    }
    if (char === "\\" && index + 1 < input.length) {
      current += input[index + 1];
      index += 1;
      continue;
    }
    current += char;
  }
  if (hasToken) args.push(current);
  return args;
};
