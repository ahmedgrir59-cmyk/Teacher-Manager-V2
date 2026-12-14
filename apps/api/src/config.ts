import { z } from "zod";

const envSchema = z.object({
  TM_LOCAL_API_HOST: z.literal("127.0.0.1").default("127.0.0.1"),
  DATABASE_URL: z.string().min(1).default("file:./teacher-manager.db")
});

export type LocalApiConfig = z.infer<typeof envSchema>;
export function readConfig(env: NodeJS.ProcessEnv = process.env): LocalApiConfig {
  return envSchema.parse(env);
}
