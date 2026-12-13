/** The page number in the address. Anything that is not a whole number of 1 or more means page 1. */
export function pageFrom(value: string | null): number {
  const page = Number(value);
  return Number.isSafeInteger(page) && page >= 1 ? page : 1;
}
