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

export type Shelf = {
  id: string
  name: string
  color: string
  /** 책장 안의 책 id (정렬된 순서) */
  bookIds: string[]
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

const json = <T,>(method: string, path: string, body: unknown) =>
  request<T>(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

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
  listShelves: () => request<{ shelves: Shelf[] }>('/api/shelves'),
  createShelf: (name: string, color: string) => json<{ shelf: Shelf }>('POST', '/api/shelves', { name, color }),
  updateShelf: (id: string, patch: { name?: string; color?: string }) =>
    json<{ ok: true }>('PATCH', `/api/shelves/${id}`, patch),
  deleteShelf: (id: string) => request<{ ok: true }>(`/api/shelves/${id}`, { method: 'DELETE' }),
  reorderShelves: (ids: string[]) => json<{ ok: true }>('PUT', '/api/shelves/order', { ids }),
  setShelfBooks: (id: string, bookIds: string[]) => json<{ ok: true }>('PUT', `/api/shelves/${id}/books`, { bookIds }),
  addToShelf: (id: string, bookId: string) => json<{ ok: true }>('POST', `/api/shelves/${id}/books`, { bookId }),
  removeFromShelf: (id: string, bookId: string) =>
    request<{ ok: true }>(`/api/shelves/${id}/books/${bookId}`, { method: 'DELETE' }),
  fileUrl: (id: string) => `/api/books/${id}/file`,
}
