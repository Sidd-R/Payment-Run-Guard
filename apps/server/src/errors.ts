/** An error with the HTTP status the API should answer with (the default for other errors is 409). */
export class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
