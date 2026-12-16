export class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
}

export function json(data: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers)
  for (const [name, value] of Object.entries(JSON_HEADERS)) {
    if (!headers.has(name))
      headers.set(name, value)
  }
  return new Response(JSON.stringify(data), { ...init, headers })
}

export function noContent(headers?: HeadersInit): Response {
  const response = new Response(null, { status: 204, headers })
  response.headers.set('cache-control', 'no-store')
  return response
}

export function errorResponse(status: number, message: string): Response {
  return json({ error: message }, { status })
}

export async function readJson(request: Request): Promise<unknown> {
  const type = request.headers.get('content-type') ?? ''
  if (!type.toLowerCase().startsWith('application/json'))
    throw new HttpError(415, 'Expected a JSON body.')
  try {
    return await request.json()
  }
  catch {
    throw new HttpError(400, 'The request body is not valid JSON.')
  }
}
