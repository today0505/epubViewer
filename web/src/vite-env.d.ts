/// <reference types="vite/client" />

// foliate-js는 타입 정의가 없다. 쓰는 부분만 느슨하게 선언한다.
declare module 'foliate-js/overlayer.js' {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export const Overlayer: any
}
