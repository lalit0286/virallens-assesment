/** An error whose message is safe and useful to show to the end user. */
export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
    public details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

/** Raised during ingestion when the file itself is the problem (scanned, encrypted, empty...). */
export class UserFacingError extends Error {}
