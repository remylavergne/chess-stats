// Module shape of `@/lib/api` for partial `vi.mock` factories: tests import
// this type instead of inline `typeof import(...)`, keeping one declaration.
import type * as ApiNs from "@/lib/api";

export type ApiModule = typeof ApiNs;
