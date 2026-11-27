import type { IncomingMessage, ServerResponse } from 'node:http';
export declare function handle(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  query: URLSearchParams,
  store: unknown,
): Promise<boolean>;
