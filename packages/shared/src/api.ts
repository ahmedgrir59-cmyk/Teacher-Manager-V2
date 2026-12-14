export type ApiSuccess<T> = { data: T; meta?: Record<string, unknown> };
export type ApiError = {
  error: { code: string; message: string; details?: Record<string, unknown> };
};

export type HealthPayload = {
  status: "ok";
  service: "teacher-manager-local-api";
  version: string;
};
