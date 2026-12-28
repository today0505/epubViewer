import { ApiError } from './api'

export const errorText: Record<string, string> = {
  invalid_password: '비밀번호가 맞지 않습니다.',
  too_large: '파일이 너무 큽니다. (최대 약 50MB)',
  unsupported_format: '지원하지 않는 파일입니다. epub, pdf, txt만 올릴 수 있어요.',
  empty_file: '비어 있는 파일입니다.',
  invalid_name: '책장 이름은 1~40자로 입력해 주세요.',
}

export const explain = (e: unknown) =>
  e instanceof ApiError ? (errorText[e.code] ?? `오류가 발생했습니다. (${e.code})`) : '네트워크 오류가 발생했습니다.'
