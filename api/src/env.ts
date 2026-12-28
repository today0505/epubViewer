export type Bindings = {
  DB: D1Database
  FILES: R2Bucket
  ADMIN_PASSWORD: string
  JWT_SECRET: string
}
export type Variables = { userId: string }
export type AppEnv = { Bindings: Bindings; Variables: Variables }
