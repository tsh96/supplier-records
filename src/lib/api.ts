export class ApiError extends Error {
  /** 0 means the request never reached the server. */
  constructor(readonly status: number, message: string) {
    super(message)
  }

  get isNetwork(): boolean {
    return this.status === 0
  }

  /** Errors worth retrying: the network, or the server having a bad moment. */
  get isTransient(): boolean {
    return this.status === 0 || this.status === 429 || this.status >= 500
  }
}

export async function api<T = void>(method: string, path: string, body?: unknown, init: RequestInit = {}): Promise<T> {
  let response: Response
  try {
    response = await fetch(`/api${path}`, {
      method,
      credentials: 'same-origin',
      headers: body === undefined
        ? undefined
        : { 'content-type': 'application/json' },
      body: body === undefined
        ? undefined
        : JSON.stringify(body),
      ...init,
    })
  }
  catch {
    throw new ApiError(0, 'Cannot reach the server.')
  }
  if (!response.ok) {
    const data = await response.json().catch(() => null) as { error?: string } | null
    throw new ApiError(response.status, data?.error ?? `Request failed (${response.status}).`)
  }
  if (response.status === 204)
    return undefined as T
  return await response.json() as T
}
