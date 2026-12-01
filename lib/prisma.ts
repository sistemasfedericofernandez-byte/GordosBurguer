import { PrismaClient } from "@/app/generated/prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { getCloudflareContext } from "@opennextjs/cloudflare";

/**
 * Cliente de base de datos para Node (dev) y Cloudflare Workers.
 * En Workers una conexión no se reutiliza entre pedidos: se crea un cliente por pedido y se
 * conecta por Hyperdrive (binding HYPERDRIVE) si existe, o por DATABASE_URL si no.
 */
const enWorkers = typeof navigator !== "undefined" && navigator.userAgent === "Cloudflare-Workers";

const g = globalThis as unknown as {
  prisma?: PrismaClient;
  prismaPorRequest?: WeakMap<object, PrismaClient>;
};

function crear(connectionString: string, max: number): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString, max, idleTimeoutMillis: 10000 }) });
}

function obtener(): PrismaClient {
  if (!enWorkers) {
    return (g.prisma ??= crear(process.env.DATABASE_URL as string, Number(process.env.DB_POOL_MAX) || 3));
  }
  const contexto = getCloudflareContext();
  const cache = (g.prismaPorRequest ??= new WeakMap());
  let cliente = cache.get(contexto.ctx);
  if (!cliente) {
    const env = contexto.env as { HYPERDRIVE?: { connectionString: string } };
    cliente = crear(env.HYPERDRIVE?.connectionString ?? (process.env.DATABASE_URL as string), 5);
    cache.set(contexto.ctx, cliente);
  }
  return cliente;
}

export const prisma = new Proxy({} as PrismaClient, {
  get(_t, prop) {
    const c = obtener();
    const v = Reflect.get(c, prop, c);
    return typeof v === "function" ? v.bind(c) : v;
  },
});
