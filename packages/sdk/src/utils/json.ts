import { ErrorException } from "../errors";

/** Transform number tokens in already validated JSON, skipping entire
 * strings including escaped quotes. A reviver sees 42.00000000000000001
 * already rounded to 42, and older hosts lack its source context. */
export function mapJsonNumbers(
  json: string,
  transform: (token: string) => string,
): string {
  return json.replace(/"(?:[^"\\]|\\.)*"|-?\d[\d.eE+-]*/g, (token) =>
    token.startsWith('"') ? token : transform(token),
  );
}

export function assertTypedDataIntegers(json: string): void {
  assertJsonIntegers(
    json,
    "Typed data requires safe JSON integers. Write a large integer as a quoted decimal string",
  );
}

export function assertJsonIntegers(json: string, message: string): void {
  mapJsonNumbers(json, (token) => {
    if (!/^-?\d+$/.test(token) || !Number.isSafeInteger(Number(token)))
      throw new ErrorException(message);
    return token;
  });
}
