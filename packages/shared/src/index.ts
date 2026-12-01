export type DatabaseIndex = number;

export class NexusDbError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export const MAX_SAFE_INTEGER = BigInt(Number.MAX_SAFE_INTEGER);
