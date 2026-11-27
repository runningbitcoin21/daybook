import type { IncomingMessage, ServerResponse } from 'node:http';
export declare function handleV2(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  query: URLSearchParams,
  store: unknown,
): Promise<boolean>;
export declare function verifyAuth(header: string | undefined, opts?: Record<string, unknown>): string;
export declare function readBody(req: IncomingMessage): Promise<string>;
export declare function authHeader(opts: {
  signer: { signEvent: (e: Record<string, unknown>) => Promise<Record<string, unknown>> };
  nowS?: number;
  body?: unknown;
  jti?: string;
}): Promise<string>;
