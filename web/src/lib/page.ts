import "server-only";

import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";

import { ApiError, unwrap, type ApiResult } from "@/lib/api/client";
import { parsePositiveInt } from "@/lib/format";

type RouteParams = Promise<{ id: string }>;

/** The id in a route such as /applications/12. Anything that isn't one shows the 404 page. */
export async function routeId(params: RouteParams): Promise<number> {
  await connection();
  const id = parsePositiveInt((await params).id);
  if (id === null) notFound();
  return id;
}

/** Load something that may not exist. */
export async function orNull<T>(call: Promise<ApiResult<T>>): Promise<T | null> {
  try {
    return await unwrap(call);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}

/** Load the record a page is about, or show the 404 page. */
export async function orNotFound<T>(call: Promise<ApiResult<T>>): Promise<T> {
  return (await orNull(call)) ?? notFound();
}

/** A title taken from a record. The page itself explains a missing one, so this only falls back. */
export async function titleFrom<T>(
  params: RouteParams,
  load: (id: number) => Promise<ApiResult<T>>,
  title: (record: T) => string,
  fallback: string,
): Promise<Metadata> {
  await connection();
  const id = parsePositiveInt((await params).id);
  try {
    return { title: id === null ? fallback : title(await unwrap(load(id))) };
  } catch {
    return { title: fallback };
  }
}
