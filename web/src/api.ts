export type Format = 'epub' | 'pdf' | 'txt'

export type Book = {
  id: string
  title: string
  format: Format
  size: number
  createdAt: number
  /** 업로드 후 한 번도 열지 않은 책 → 레드닷 */
  unread: boolean
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
  ) {
    super(code)
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { credentials: 'same-origin', ...init })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error ?? 'error')
  return data as T
}

export const api = {
  me: () => request<{ userId: string }>('/api/me'),
  login: (password: string) =>
    request<{ ok: true }>('/api/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password }),
    }),
  logout: () => request<{ ok: true }>('/api/logout', { method: 'POST' }),
  listBooks: () => request<{ books: Book[] }>('/api/books'),
  uploadBook: (file: File) =>
    request<{ duplicate: boolean; book: Book }>('/api/books', {
      method: 'POST',
      headers: { 'x-file-name': encodeURIComponent(file.name) },
      body: file,
    }),
  markOpened: (id: string) => request<{ ok: true }>(`/api/books/${id}/opened`, { method: 'POST' }),
  deleteBook: (id: string) => request<{ ok: true }>(`/api/books/${id}`, { method: 'DELETE' }),
  fileUrl: (id: string) => `/api/books/${id}/file`,
}
