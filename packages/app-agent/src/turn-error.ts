/** A turn that ended without an answer the app can show, with what the model last tried, if anything. */
export class TurnError extends Error {
  constructor(message: string, readonly detail?: string) {
    super(message);
  }
}
